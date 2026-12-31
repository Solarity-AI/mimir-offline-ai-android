// Loading, releasing and restoring the model that answers.
// ModelStore holds the state and calls these functions with itself.

import {AppStateStatus, Platform} from 'react-native';
import * as RNFS from '@dr.pogodin/react-native-fs';
import {runInAction, toJS} from 'mobx';
import {LlamaContext, initLlama} from 'llama.rn';
import {
  CompletionParams,
  toApiCompletionParams,
} from '../../utils/completionTypes';
import {profileFor} from '../../api/servers';
import {
  LocalCompletionEngine,
  OpenAICompletionEngine,
} from '../../api/completionEngines';
import {uiStore} from '..';
import {serverStore} from '../ServerStore';
import {routerStore} from '../RouterStore';
import {chatSessionStore} from '../ChatSessionStore';
import {
  resolveDraftCandidate,
  unpairedDraftCandidate,
} from '../draftResolution';
import {isDraftOnlyModel, isDraftVerdictPending} from '../../utils/mtp';
import {
  classifyGGUFMetadata,
  classifyGGUFModel,
  inspectLocalGGUFFile,
} from '../../utils/ggufClassification';
import {diagnoseModelLoadError} from '../../utils/modelLoadErrors';
import {stopQuietly} from '../../utils/stopQuietly';
import {storageKindOf} from '../../services/modelFolder';
import {
  capabilityDeps,
  CrashRecovery,
  initWithFallback,
  loadSentinel,
  modelQuarantineKey,
  withLoad,
} from '../../services/capability';
import {
  DraftConfig,
  Model,
  ModelOrigin,
  RemoteModelCaps,
  RemoteSessionBinding,
  ServerConfig,
} from '../../utils/types';
import {createErrorState} from '../../utils/errors';
import {chatSessionRepository} from '../../repositories/ChatSessionRepository';
import {readTotalMemory} from '../../services/memory';
import {toServerType} from '../../utils/serverTypes';
import {capsMatchBinding} from '../../utils/remoteCaps';
import {vtrace} from '../../utils/voiceTrace';
import {createContextInitParams} from '../../utils/contextInitParamsVersions';
import NativeHardwareInfo from '../../specs/NativeHardwareInfo';
import {
  applyMemoryChanges,
  getModelMemoryRequirement,
  MemoryChange,
} from '../../utils/memoryEstimator';
import {pairedDraftModel} from './memory';
import type {ModelStore} from '../ModelStore';

const answersSession = (
  caps: RemoteModelCaps | undefined,
  binding: RemoteSessionBinding,
): boolean =>
  capsMatchBinding(caps, binding, binding.modelId) &&
  caps?.samplerDefaults !== undefined;

export function markAutoReleased(store: ModelStore, modelId: string) {
  // Skip auto-release for remote models (no native context to release)
  const model = store.activeModel;
  if (model?.origin === ModelOrigin.REMOTE) {
    return;
  }
  console.log('Marking auto-released: ', modelId);
  store.autoReleasedHere = true;
  runInAction(() => {
    store.wasAutoReleased = true;
    store.lastAutoReleasedModelId = modelId;
  });
}

export function clearAutoReleaseFlags(store: ModelStore) {
  console.log('Clearing auto-release flags');
  runInAction(() => {
    store.wasAutoReleased = false;
    store.lastAutoReleasedModelId = undefined;
  });
}

export async function checkAndReloadAutoReleasedModel(store: ModelStore) {
  // A background task may own the live engine while a previous session's
  // deferred restore is still pending. Leave it pending until ownership ends.
  if (store.autoReleaseDisabledReasons.size > 0) {
    return;
  }
  if (store.wasAutoReleased && !store.autoReleasedHere) {
    // Flags from the last process: a model load that crashed it never
    // auto-reloads (see services/capability/sentinel.ts).
    if (await loadSentinel.recover()) {
      store.clearAutoReleaseFlags();
      return;
    }
  }
  if (store.autoReleaseDisabledReasons.size > 0) {
    return;
  }
  if (store.wasAutoReleased && store.lastAutoReleasedModelId) {
    // Skip if the auto-released model ID refers to a remote model
    if (store.lastAutoReleasedModelId.includes('/')) {
      const remoteModel = store.remoteModels.find(
        m => m.id === store.lastAutoReleasedModelId,
      );
      if (remoteModel) {
        store.clearAutoReleaseFlags();
        return;
      }
    }
    const model = store.models.find(
      m => m.id === store.lastAutoReleasedModelId && m.isDownloaded,
    );
    store.clearAutoReleaseFlags();
    const endLoad = store.beginLoad();
    try {
      if (model) {
        store.pendingModelId = model.id;
        await store.contextOperationMutex;
        if (
          store.pendingModelId !== model.id ||
          store.wasAutoReleased ||
          store.autoReleaseDisabledReasons.size > 0
        ) {
          return;
        }
        if (store.appState === 'background') {
          // Home was pressed again during native teardown.
          store.markAutoReleased(model.id);
          return;
        }
        console.log('Reloading auto-released model:', model.id);
        await store.initContext(model);
      }
    } finally {
      endLoad();
      // The reload is no longer owed; if it did not load, say so.
      store.dropStaleActiveModel();
    }
  }
}

/**
 * A process killed in the background leaves the auto-release flags behind
 * (they are persisted). Reload that model at launch only in the foreground
 * and only when nothing else is loading or loaded; the reload itself skips
 * a model whose load crashed the last process.
 */
export async function restoreAutoReleasedModel(store: ModelStore) {
  if (!store.wasAutoReleased || store.autoReleaseDisabledReasons.size > 0) {
    return;
  }
  if (store.engine || store.isContextLoading || store.loadsInFlight.size > 0) {
    store.clearAutoReleaseFlags();
    return;
  }
  if (store.appState === 'background' || store.appState === 'inactive') {
    return; // handleAppStateChange reloads it on the first return
  }
  await store.checkAndReloadAutoReleasedModel();
}

/**
 * Marks a model load as running until the returned callback is called, so
 * acquireGeneration can wait for it instead of finding no engine.
 */
export function beginLoad(store: ModelStore): () => void {
  let done!: () => void;
  const settled = new Promise<void>(resolve => {
    done = resolve;
  });
  store.loadsInFlight.add(settled);
  return () => {
    store.loadsInFlight.delete(settled);
    done();
  };
}

/**
 * `activeModelId` is what the UI shows as loaded. A release keeps it only
 * while an auto-release reload is owed; once a load, reload or switch has
 * settled without an engine, nothing is loaded and it must not say so.
 */
export function dropStaleActiveModel(store: ModelStore) {
  const loaded = store.engine || store.context;
  if (!loaded && !store.wasAutoReleased && store.activeModelId) {
    runInAction(() => {
      store.activeModelId = undefined;
    });
  }
}

/** dropStaleActiveModel, unless another load still owns the outcome. */
export function settleShownModel(store: ModelStore) {
  if (store.loadsInFlight.size === 0) {
    store.dropStaleActiveModel();
  }
}

/** Ignore UI-hidden alone. Recheck ownership after any earlier load or release. */
export async function handleMemoryPressure(store: ModelStore) {
  if (store.appState !== 'background' || !store.isAutoReleaseEnabled) {
    return;
  }
  const visit = store.backgroundVisit;
  const release = store.contextOperationMutex.then(async () => {
    if (
      visit !== store.backgroundVisit ||
      store.appState !== 'background' ||
      !store.isAutoReleaseEnabled ||
      store.isGenerationBusy ||
      !store.activeModelId ||
      !store.context ||
      (store.isContextLoading &&
        store.loadingModel?.id !== store.activeModelId) ||
      store.activeModel?.origin === ModelOrigin.REMOTE
    ) {
      return;
    }
    store.markAutoReleased(store.activeModelId);
    await store._releaseContextInternal();
  });
  store.contextOperationMutex = release.catch(() => {});
  await release;
}

export async function handleAppStateChange(
  store: ModelStore,
  nextAppState: AppStateStatus,
) {
  const prevAppState = store.appState;
  runInAction(() => {
    store.appState = nextAppState;
    if (nextAppState !== 'background') {
      store.backgroundVisit++;
    }
  });
  console.log(`App state change: ${prevAppState} → ${nextAppState}`);

  if (prevAppState?.match(/inactive|background/) && nextAppState === 'active') {
    // Coming to foreground - check if we need to reload auto-released model
    await store.checkAndReloadAutoReleasedModel();
    store.probeSessionCapsIfUnanswered();
  }
}

/**
 * Remote models are exempt from auto-release, so a session survives
 * backgrounding, but its capability probe may not have: iOS can tear the
 * request down, and the first probe is the one that raises the local-network
 * prompt, so a grant always arrives after it already failed. A server
 * repointed away from the session's url is skipped: it cannot answer for it.
 */
export function probeSessionCapsIfUnanswered(store: ModelStore): boolean {
  const binding = store.activeRemoteBinding;
  if (
    !binding ||
    answersSession(serverStore.remoteCaps[binding.modelId], binding)
  ) {
    return false;
  }
  const server = serverStore.servers.find(s => s.id === binding.serverId);
  if (
    !server ||
    server.url !== binding.url ||
    !profileFor(server.serverType).hasProps
  ) {
    return false;
  }
  serverStore
    .fetchRemoteModelCaps(binding.serverId, binding.remoteModelId)
    .catch(() => {});
  return true;
}

/**
 * A llama.cpp router proxies GET /props to the model only with autoload on,
 * so the probe fired at selection time cannot land for a model that is not
 * resident yet. The first finished completion guarantees residency.
 */
export function reprobeRemoteCapsAfterCompletion(store: ModelStore): void {
  const binding = store.activeRemoteBinding;
  if (store.postCompletionProbeFor === binding) {
    return;
  }
  if (store.probeSessionCapsIfUnanswered()) {
    store.postCompletionProbeFor = binding;
  }
}

export async function reinitializeContext(store: ModelStore) {
  if (store.activeModelId) {
    const model = store.models.find(m => m.id === store.activeModelId);
    if (model) {
      await store.initContext(model);
    }
  }
}

/**
 * Determines whether multimodal (vision) should be enabled for a model load.
 *
 * Resolves multimodal config: enables vision if model supports it and a projection
 * model is available (explicit path or downloaded default).
 *
 * @returns
 * - isMultimodalInit: true if we should initialize with vision support
 * - resolvedMmProjPath: file path to the projection model (only if isMultimodalInit=true)
 * - projectionModel: the Model object for the projection (only when auto-resolved from defaults)
 *
 * Note: This is a read-only operation safe to call outside the mutex.
 */
export async function resolveMultimodalConfig(
  store: ModelStore,
  model: Model,
  mmProjPath?: string,
): Promise<{
  isMultimodalInit: boolean;
  resolvedMmProjPath?: string;
  projectionModel?: Model;
}> {
  const visionEnabled = store.getModelVisionPreference(model);

  // Priority 1: Explicit path provided by caller
  if (mmProjPath && visionEnabled) {
    return {isMultimodalInit: true, resolvedMmProjPath: mmProjPath};
  }

  // Priority 2: Auto-resolve from model's default projection model
  if (
    model.supportsMultimodal &&
    model.defaultProjectionModel &&
    visionEnabled
  ) {
    const projectionModel = store.models.find(
      m => m.id === model.defaultProjectionModel,
    );
    if (projectionModel?.isDownloaded) {
      const resolvedPath = await store.getModelFullPath(projectionModel);
      return {
        isMultimodalInit: true,
        resolvedMmProjPath: resolvedPath,
        projectionModel,
      };
    }
  }

  // Default: No multimodal support
  return {isMultimodalInit: false};
}

export async function resolveDraftConfig(
  store: ModelStore,
  model: Model,
): Promise<DraftConfig> {
  const candidate = resolveDraftCandidate(
    model,
    store.models,
    store.contextInitParams,
  );
  if (candidate.mode !== 'paired') {
    return candidate;
  }

  const resolvedDraftPath = await store.getModelFullPath(candidate.draftModel);
  if (resolvedDraftPath) {
    return {
      mode: 'paired',
      resolvedDraftPath,
      draftModel: candidate.draftModel,
    };
  }

  return unpairedDraftCandidate(model);
}

/**
 * Take exclusive ownership of the native context for the e2e benchmark
 * runner. Sets `benchmarkActive` synchronously so any new auto-load is
 * gated, then drains the mutex (in case one is already in flight) and
 * releases whatever context exists. After this resolves, the runner can
 * safely call `initLlama` directly without racing the rest of the app.
 *
 * Pairs with `exitBenchmarkMode()`. The runner MUST call exit even on
 * failure paths or chat / header / sheet inits will stay rejected.
 */
export async function enterBenchmarkMode(store: ModelStore): Promise<void> {
  runInAction(() => {
    store.benchmarkActive = true;
  });

  const op = store.contextOperationMutex.then(async () => {
    // Release any context the rest of the app loaded (e.g. ChatView's
    // auto-load on cold launch). clearActiveModel:true so the queued
    // post-mutex callers see a clean slate if they ever run.
    await store._releaseContextInternal(true);
  });
  store.contextOperationMutex = op.then(() => {}).catch(() => {});
  await op;
}

/**
 * Hand context ownership back to the rest of the app. Intentionally
 * trivial — no native work — so it's safe to call from a `finally` block.
 */
export function exitBenchmarkMode(store: ModelStore): void {
  runInAction(() => {
    store.benchmarkActive = false;
  });
}

/**
 * Initialize a model context, optionally with multimodal support.
 *
 * Architecture:
 * - Phase 1 (outside mutex): Resolve config, check memory, show alert if needed
 * - Phase 2 (inside mutex): Release old context, load new context
 *
 * The "last-one-wins" pattern uses pendingModelId set at the START, then checked
 * both after the Alert (to skip if superseded) and inside the mutex (final check).
 * Note: "last-one-wins" not always loading the last tapped model, but it's ok, as
 * long as it is not leading the deadlock or mem leak.
 *
 * @param model The main LLM model to initialize
 * @param mmProjPath Optional path to a projection model for multimodal support
 * @returns The initialized LlamaContext, or null if cancelled/skipped
 */
export async function initContext(
  store: ModelStore,
  model: Model,
  mmProjPath?: string,
) {
  // Benchmark mode owns the native context lifecycle end-to-end.
  // Reject synchronously so any racing caller (ChatView auto-load, header,
  // sheet) fails fast instead of silently shadowing the matrix's per-cell
  // devices / n_gpu_layers via the "already loaded → skip" path.
  if (store.benchmarkActive) {
    throw new Error(
      '[ModelStore] initContext rejected: benchmark mode is active',
    );
  }

  const preClassification = classifyGGUFModel(model);
  if (isDraftOnlyModel(model) || !preClassification.isStandaloneChat) {
    store.logDraftOnlyRefusal(model);
    store.recordModelLoadFailure(model, new Error(preClassification.reason), {
      classification: preClassification,
      failedStep: 'Pre-load GGUF model check',
      stage: 'loader',
    });
    store.settleShownModel();
    return null;
  }

  // === Phase 1: Pre-flight checks OUTSIDE mutex ===

  // Mark intent immediately - this is the "last-one-wins" tracking
  // If another model is requested while we're showing an Alert, their
  // pendingModelId will overwrite ours and we'll detect it later
  store.pendingModelId = model.id;
  const endLoad = store.beginLoad();

  // Set loading state immediately for UI feedback
  runInAction(() => {
    store.isContextLoading = true;
    store.loadingModel = model;
  });

  try {
    if (
      isDraftVerdictPending(model) ||
      (!model.ggufRole &&
        !classifyGGUFMetadata(model.ggufMetadata, model.filename))
    ) {
      await store.fetchAndPersistGGUFMetadata(model);
      const postClassification = classifyGGUFModel(model);
      if (isDraftOnlyModel(model) || !postClassification.isStandaloneChat) {
        store.logDraftOnlyRefusal(model);
        store.recordModelLoadFailure(
          model,
          new Error(postClassification.reason),
          {
            classification: postClassification,
            failedStep: 'Pre-load GGUF header inspection',
            stage: 'loader',
          },
        );
        if (store.pendingModelId === model.id) {
          store.pendingModelId = null;
        }
        return null;
      }
    }

    // Resolve multimodal configuration
    const {isMultimodalInit, resolvedMmProjPath, projectionModel} =
      await store.resolveMultimodalConfig(model, mmProjPath);

    const draftConfig = await store.resolveDraftConfig(model);

    // Admit, shrink or refuse the load before releasing a working model.
    // Phase 1 accounts for the currently loaded model's releasable bytes;
    // Phase 2 re-plans with fresh live available memory after release + purge.
    const reclaimableBytes =
      store.context && store.activeModelId !== model.id
        ? store.releasableLoadedBytes()
        : 0;
    const plan = await store.planMemoryForLoad(
      model,
      projectionModel,
      draftConfig,
      reclaimableBytes,
    );
    if (plan?.kind === 'reject') {
      console.warn(`[ModelStore] Load refused: ${plan.reason}`);
      store.recordModelLoadFailure(
        model,
        new Error(`Model loading refused: ${plan.reason}`),
        {
          memoryRejectedReason: plan.reason,
          deviceMemoryBytes: plan.budgetBytes,
          failedStep: 'Memory planner pre-load check',
          stage: 'loader',
        },
      );
      store.showMemoryReject(plan);
      throw new Error(`Model loading refused: ${plan.reason}`);
    }
    const memoryChanges = plan?.kind === 'downgrade' ? plan.changes : [];
    if (memoryChanges.length > 0) {
      console.log(
        `[ModelStore] Memory plan for "${model.name}":`,
        JSON.stringify(memoryChanges),
      );
    }

    // Check memory and get user confirmation if needed (no mutex - UI interaction)
    const draftModel = pairedDraftModel(draftConfig);
    const shouldProceed = await store.checkMemoryAndConfirm(
      model,
      isMultimodalInit,
      projectionModel,
      draftModel,
      memoryChanges,
      store.freeMemoryShortfall(
        plan,
        model.size + (projectionModel?.size ?? 0) + (draftModel?.size ?? 0),
        reclaimableBytes,
      ),
    );

    if (!shouldProceed) {
      throw new Error('Model loading cancelled by user');
    }

    // After Alert (if shown), check if we're still the intended model
    // Another model request might have come in while user was deciding
    if (store.pendingModelId !== model.id) {
      console.log(
        `[ModelStore] Skipping "${model.name}" - user switched to "${store.pendingModelId}" during confirmation`,
      );
      return null;
    }

    const alreadyLoaded = store.activeModelId === model.id && store.context;
    if (!alreadyLoaded && !(await store.checkStorageAndConfirm())) {
      throw new Error('Model loading cancelled by user');
    }

    // === Phase 2: Execute context operations WITH mutex ===

    const operationPromise = store.contextOperationMutex.then(async () => {
      // A benchmark may have started while this load sat in the mutex
      // queue (cold-launch deep-link race). Bail before doing native work
      // — enterBenchmarkMode will release any context we leave behind.
      if (store.benchmarkActive) {
        console.log(
          `[ModelStore] Skipping queued load for "${model.name}" - benchmark mode is active`,
        );
        return null;
      }

      // Final check if this request is still current (last-one-wins)
      // This catches race conditions where another request queued while we waited
      if (store.pendingModelId !== model.id) {
        console.log(
          `[ModelStore] Skipping outdated load for "${model.name}" - user now wants model "${store.pendingModelId}"`,
        );
        return null;
      }

      // Skip if already loaded
      if (store.activeModelId === model.id && store.context) {
        console.log(
          `[ModelStore] Model "${model.name}" is already loaded, skipping`,
        );
        return store.context;
      }

      // Release existing context and return freed arenas to the OS before
      // checking real post-release memory and initializing the next model.
      try {
        await store._releaseContextInternal();
      } catch (error) {
        store.dropStaleActiveModel();
        store.recordModelLoadFailure(model, error, {
          failedStep: 'Release previous model',
          stage: 'loader',
          memoryRejectedReason: (error as Error).message,
        });
        throw error;
      }

      // Small delay for native cleanup before loading next model
      await new Promise(resolve => setTimeout(resolve, 100));

      // Re-plan against fresh post-release live available memory so a stale
      // Phase 1 read or concurrent app memory growth cannot trigger an OS kill.
      const postReleasePlan = await store.planMemoryForLoad(
        model,
        projectionModel,
        draftConfig,
        0,
      );
      if (postReleasePlan?.kind === 'reject') {
        console.warn(
          `[ModelStore] Post-release load refused: ${postReleasePlan.reason}`,
        );
        store.dropStaleActiveModel();
        store.recordModelLoadFailure(
          model,
          new Error(`Model loading refused: ${postReleasePlan.reason}`),
          {
            memoryRejectedReason: postReleasePlan.reason,
            deviceMemoryBytes: postReleasePlan.budgetBytes,
            failedStep: 'Post-release live memory check',
            stage: 'loader',
          },
        );
        store.showMemoryReject(postReleasePlan);
        throw new Error(`Model loading refused: ${postReleasePlan.reason}`);
      }
      const effectiveMemoryChanges =
        postReleasePlan?.kind === 'downgrade'
          ? postReleasePlan.changes
          : postReleasePlan?.kind === 'admit'
            ? []
            : memoryChanges;
      if (effectiveMemoryChanges.length > 0) {
        console.log(
          `[ModelStore] Post-release memory plan for "${model.name}":`,
          JSON.stringify(effectiveMemoryChanges),
        );
      }

      // Proceed with actual initialization
      try {
        return await store.proceedWithInitialization(
          model,
          resolvedMmProjPath,
          isMultimodalInit,
          projectionModel,
          draftConfig,
          effectiveMemoryChanges,
        );
      } catch (error) {
        // The old context is already gone; do not leave it shown as loaded.
        store.dropStaleActiveModel();
        throw error;
      }
    });

    // Keep mutex chain intact by swallowing errors
    store.contextOperationMutex = operationPromise
      .then(() => {})
      .catch(() => {});

    return await operationPromise;
  } finally {
    endLoad();
    runInAction(() => {
      store.isContextLoading = false;
      store.loadingModel = undefined;
    });
    // A caller may have released the context before this load (the
    // increase-context sheet); a cancel or refusal leaves nothing loaded.
    store.settleShownModel();
  }
}

export function logDraftOnlyRefusal(store: ModelStore, model: Model) {
  console.log(`[ModelStore] initContext refused: non-chat ${model.id}`);
}

export function recordModelLoadFailure(
  store: ModelStore,
  model: Model,
  error: unknown,
  options?: {
    classification?: ReturnType<typeof classifyGGUFModel>;
    memoryRejectedReason?: string;
    fileExists?: boolean;
    fileIntegrityError?: string | null;
    deviceMemoryBytes?: number;
    stage?: 'download' | 'loader' | 'engine';
    failedStep?: string;
    contextParams?: Record<string, unknown>;
  },
) {
  const diagnosis = diagnoseModelLoadError({
    error,
    model,
    classification: options?.classification,
    memoryRejectedReason: options?.memoryRejectedReason,
    fileExists: options?.fileExists,
    fileIntegrityError: options?.fileIntegrityError,
    deviceMemoryBytes: options?.deviceMemoryBytes,
    stage: options?.stage,
    failedStep: options?.failedStep,
  });
  const errorState = createErrorState(
    new Error(diagnosis.plainMessage),
    'modelInit',
    undefined,
    {
      modelId: model.id,
      modelName: model.name,
      modelFilename: model.filename,
      modelUrl: model.hfUrl,
      modelSize: model.size,
      contextParams: options?.contextParams,
      diagnosis,
      rawError: diagnosis.rawError,
      failureCategory: diagnosis.category,
      provenCause: diagnosis.provenCause,
      failedStep: diagnosis.failedStep,
      stage: diagnosis.who,
      occurredAt: new Date().toISOString(),
    },
  );
  runInAction(() => {
    store.modelLoadError = errorState;
  });
}

/**
 * Proceed with the actual model initialization after device capability checks
 */
export async function proceedWithInitialization(
  store: ModelStore,
  model: Model,
  mmProjPath?: string,
  isMultimodalInit: boolean = false,
  projectionModel?: Model,
  draftConfig?: DraftConfig,
  memoryChanges: MemoryChange[] = [],
): Promise<LlamaContext> {
  const filePath = await store.getModelFullPath(model);
  if (!filePath) {
    throw new Error('Model path is undefined');
  }

  runInAction(() => {
    store.isMultimodalActive = false; // Reset until we confirm it's enabled
    store.activeProjectionModelId = projectionModel?.id;
  });

  // Get all effective initialization settings BEFORE try block
  // so they're available for error reporting if initialization fails
  const effectiveSettings = applyMemoryChanges(
    await store.getEffectiveContextInitParams(filePath, draftConfig),
    memoryChanges,
  );

  let loadedCtx: LlamaContext | undefined;
  try {
    let t0 = Date.now();
    // The broker loads the user's selection first; on a typed llama.rn init
    // error it retries down the backend ladder to CPU (Android only).
    const {
      ctx,
      params: loadedSettings,
      backend,
    } = await initWithFallback({
      params: effectiveSettings,
      model: {filename: model.filename, key: modelQuarantineKey(model)},
      init: settings => {
        // Time the attempt that loads, not the backends that failed before.
        t0 = Date.now();
        return initLlama(
          {
            model: filePath,
            ...settings, // Use effectiveSettings without version for llama.rn
            use_progress_callback: true,
          },
          (_progress: number) => {
            //console.log('progress: ', _progress);
          },
        );
      },
      deps: capabilityDeps,
    });
    loadedCtx = ctx;
    const t1 = Date.now();
    // Load-time hook for the storage comparison (#51, measured on the S25 harness).
    console.log('[ModelLoad]', {
      modelId: model.id,
      storage: storageKindOf(filePath),
      bytes: model.size,
      ms: t1 - t0,
      use_mmap: loadedSettings.use_mmap,
      no_extra_bufts: loadedSettings.no_extra_bufts,
      n_ctx: loadedSettings.n_ctx,
      n_gpu_layers: loadedSettings.n_gpu_layers,
      n_threads: loadedSettings.n_threads,
    });

    // If a newer model request arrived while initLlama ran, release this
    // context immediately so 2 models never stay resident in memory.
    if (store.pendingModelId !== null && store.pendingModelId !== model.id) {
      console.log(
        `[ModelStore] Releasing superseded load "${model.name}" in favor of "${store.pendingModelId}"`,
      );
      try {
        await store.releaseNativeContext(loadedCtx);
        await NativeHardwareInfo.purgeNativeAllocator().catch(() => {});
      } finally {
        loadedCtx = undefined;
        await loadSentinel.disarm();
      }
      return null as unknown as LlamaContext;
    }

    // Create properly versioned ContextInitParams from what actually loaded
    const contextInitParams = createContextInitParams(loadedSettings);

    await store.updateModelStopTokens(ctx, model);

    // Check and update thinking capabilities
    await store.updateModelThinkingCapabilities(ctx, model);

    // Initialize multimodal support if mmproj path was provided
    if (isMultimodalInit && mmProjPath) {
      try {
        console.log('Initializing multimodal support with path:', mmProjPath);

        // Initialize multimodal with the new API format
        // Apply effective value: clamp image_max_tokens to n_ctx
        const success = await ctx.initMultimodal({
          path: mmProjPath,
          use_gpu: !store.contextInitParams.no_gpu_devices,
          image_max_tokens: Math.min(
            store.contextInitParams.image_max_tokens ?? 512,
            effectiveSettings.n_ctx ?? store.contextInitParams.n_ctx,
          ),
        });

        if (!success) {
          console.error('Failed to initialize multimodal support');
        } else {
          console.log('Multimodal support initialized successfully');
          // Verify that multimodal is now enabled
          const isEnabled = await ctx.isMultimodalEnabled();
          console.log('Multimodal enabled status:', isEnabled);

          // Update the multimodal active flag
          runInAction(() => {
            store.isMultimodalActive = isEnabled;
          });
        }
      } catch (error) {
        console.error('Error initializing multimodal support:', error);
        runInAction(() => {
          store.isMultimodalActive = false;
          store.activeProjectionModelId = undefined;
        });
      }
    }

    runInAction(() => {
      store.context = ctx;
      // The first token clears the load sentinel: the backend works.
      store.engine = new LocalCompletionEngine(ctx, () => {
        loadSentinel.disarm();
      });
      store.activeRemoteBinding = undefined;
      store.activeContextSettings = contextInitParams;
      store.loadStats = withLoad(store.loadStats, {
        modelId: model.id,
        backend,
        nGpuLayers: loadedSettings.n_gpu_layers ?? 0,
        nCtx: loadedSettings.n_ctx ?? 0,
        nThreads: loadedSettings.n_threads,
        loadMs: t1 - t0,
      });
      store.setActiveModel(model.id);
      if (store.pendingModelId === model.id) {
        store.pendingModelId = null;
      }
    });
    loadedCtx = undefined;

    try {
      const loadedBytes = getModelMemoryRequirement(
        model,
        projectionModel,
        memoryChanges.length > 0
          ? store.plannedEstimateSettings(memoryChanges)
          : store.memoryEstimateSettings,
        pairedDraftModel(draftConfig),
      );
      runInAction(() => {
        store.loadedModelBytes = loadedBytes;
      });
    } catch (error) {
      console.warn('[ModelStore] Failed to estimate loaded model:', error);
    }

    // Update largestSuccessfulLoad using GGUF estimator
    try {
      const estimated = getModelMemoryRequirement(
        model,
        projectionModel,
        {...contextInitParams, state_cache_budget_mb: 0},
        pairedDraftModel(draftConfig),
      );
      runInAction(() => {
        if (
          store.largestSuccessfulLoad === undefined ||
          estimated > store.largestSuccessfulLoad
        ) {
          store.largestSuccessfulLoad = estimated;
        }
      });
    } catch (error) {
      console.warn(
        '[ModelStore] Failed to update largestSuccessfulLoad:',
        error,
      );
    }

    return ctx;
  } catch (error) {
    if (loadedCtx) {
      try {
        await store.releaseNativeContext(loadedCtx);
        await NativeHardwareInfo.purgeNativeAllocator().catch(() => {});
      } catch (releaseErr) {
        console.warn(
          '[ModelStore] Failed to release partial context after error:',
          releaseErr,
        );
      }
    }
    console.error(
      `Failed to initialize model context for "${model.name}" (${model.id}):`,
      error,
    );

    // Diagnose why loading failed using the file's real GGUF header, integrity,
    // device RAM, and the engine's own error so the user gets 1 plain sentence
    // + next step, and the offline 6-answer problem report is filled from facts.
    let fileExists: boolean | undefined;
    let deviceMemoryBytes: number | undefined;
    let classification = classifyGGUFModel(model);
    try {
      fileExists = await RNFS.exists(filePath);
      if (fileExists && classification.source !== 'metadata') {
        const localProbe = await inspectLocalGGUFFile(filePath, model.filename);
        if (localProbe) {
          classification = localProbe.classification;
        }
      }
    } catch {
      // Best-effort diagnostics only.
    }
    try {
      const mem = await readTotalMemory();
      if (mem.state === 'read' && mem.bytes > 0) {
        deviceMemoryBytes = mem.bytes;
      }
    } catch {
      // Best-effort diagnostics only.
    }

    store.recordModelLoadFailure(model, error, {
      classification,
      fileExists,
      deviceMemoryBytes,
      stage: 'engine',
      failedStep: 'Native llama.rn model load',
      contextParams: effectiveSettings as unknown as Record<string, unknown>,
    });
    // A clean load failure: the process survived it.
    await loadSentinel.disarm();

    throw error;
  } finally {
    runInAction(() => {
      store.lastUsedModelId = model.id;
    });
  }
}

/**
 * On Android, a model load that crashed the last process quarantined its
 * backend (see services/capability/sentinel.ts); say so once.
 */
export async function checkLastLoadCrash(): Promise<CrashRecovery | null> {
  const crash = await loadSentinel.recover();
  if (crash) {
    uiStore.setChatWarning({
      code: 'unknown',
      message:
        crash.backend === 'hexagon'
          ? uiStore.l10n.chat.loadCrashedOnNpu
          : uiStore.l10n.chat.loadCrashedOnGpu,
      context: 'chat',
      recoverable: true,
      severity: 'warning',
    });
  }
  return crash;
}

/** Internal release - caller must already hold the mutex. */
export async function _releaseContextInternal(
  store: ModelStore,
  clearActiveModel: boolean = false,
) {
  console.log('attempt to release');
  chatSessionStore.exitEditMode();
  store.isReleasingContext = true;
  try {
    vtrace('abortActive', {
      by: 'release',
      clearActiveModel,
      app: store.appState,
    });
    await store.generationSlot.abortActive();
    return await store.releaseEngine(clearActiveModel);
  } finally {
    store.isReleasingContext = false;
  }
}

// Serialize every disposal, including an overtaken or partially loaded model.
// If native release rejects, retry it before any subsequent allocation.
export async function releaseNativeContext(
  store: ModelStore,
  context: LlamaContext,
) {
  try {
    await context.release();
    store.pendingRelease = undefined;
  } catch {
    store.pendingRelease = context;
    throw new Error(
      'Mimir could not free the previous model — try again or restart Mimir.',
    );
  }
}

export async function releaseEngine(
  store: ModelStore,
  clearActiveModel: boolean,
) {
  if (store.pendingRelease) {
    await store.releaseNativeContext(store.pendingRelease);
    await NativeHardwareInfo.purgeNativeAllocator().catch(() => {});
  }
  if (!store.context) {
    // For remote models or deletion scenarios, clear engine and state
    if (store.engine || clearActiveModel) {
      // Stop any active remote completion
      if (store.engine) {
        try {
          await store.engine.stopCompletion();
        } catch {
          // Ignore errors from stopping remote completion
        }
      }
      runInAction(() => {
        store.engine = undefined;
        store.activeRemoteBinding = undefined;
        if (clearActiveModel) {
          store.activeModelId = undefined;
        }
        store.isMultimodalActive = false;
        store.activeProjectionModelId = undefined;
      });
    }
    if (!store.engine && !clearActiveModel) {
      return 'No context to release';
    }
    return 'Remote engine cleared';
  }

  try {
    if (store.isMultimodalActive) {
      console.log('Releasing multimodal context first');
      try {
        await store.context.releaseMultimodal();
        // Immediately clear multimodal state after successful release
        runInAction(() => {
          store.isMultimodalActive = false;
          store.activeProjectionModelId = undefined;
        });
        console.log('Multimodal context released and state cleared');
      } catch (error) {
        console.error('Error releasing multimodal context:', error);
        // Even if release fails, clear the state to prevent blocking deletion
        runInAction(() => {
          store.isMultimodalActive = false;
          store.activeProjectionModelId = undefined;
        });
      }
    }

    // Then release the main context
    await store.releaseNativeContext(store.context);
    console.log('released');
  } catch (error) {
    console.error('Error during context release:', error);
    throw error;
  } finally {
    // Unloaded without a crash: a later death is not this load's fault.
    await loadSentinel.disarm();
    runInAction(() => {
      store.context = undefined;
      store.engine = undefined;
      store.activeRemoteBinding = undefined;
      store.activeContextSettings = undefined;
      store.loadedModelBytes = undefined;
      // Ensure multimodal state is cleared even if something went wrong above
      store.isMultimodalActive = false;
      store.activeProjectionModelId = undefined;
      // Clear active model if requested (for deletion scenarios)
      if (clearActiveModel) {
        store.activeModelId = undefined;
      }
    });

    // Return freed native allocator pages (Scudo on Android) to the OS
    // immediately so switching models never leaves 2 models resident in RAM.
    try {
      const purge = await NativeHardwareInfo.purgeNativeAllocator();
      console.log(
        `[ModelStore] Native allocator purge: purged=${purge.purged} rss=${Math.round(purge.rss_kb_before / 1024)}MB->${Math.round(purge.rss_kb_after / 1024)}MB`,
      );
    } catch (error) {
      console.warn('[ModelStore] Native allocator purge failed:', error);
    }

    // Update availableMemoryCeiling after release (clean state)
    try {
      const availableBytes = await NativeHardwareInfo.getAvailableMemory();
      runInAction(() => {
        if (
          store.availableMemoryCeiling === undefined ||
          availableBytes > store.availableMemoryCeiling
        ) {
          store.availableMemoryCeiling = availableBytes;
        }
      });
    } catch (error) {
      console.warn(
        '[ModelStore] Failed to update availableMemoryCeiling:',
        error,
      );
    }
  }
  return 'Context released successfully';
}

/** Acquires mutex before releasing context. */
export async function releaseContext(
  store: ModelStore,
  clearActiveModel: boolean = false,
) {
  const operationPromise = store.contextOperationMutex.then(async () => {
    return store._releaseContextInternal(clearActiveModel);
  });

  // Swallow errors to keep mutex chain intact
  store.contextOperationMutex = operationPromise.then(() => {}).catch(() => {});

  return operationPromise;
}

export async function manualReleaseContext(store: ModelStore) {
  store.pendingModelId = null;
  await store.releaseContext(true); // Clear active model for manual release
}

/**
 * Set a remote model as the active model and create an OpenAI completion engine.
 * Releases any active local context first.
 */
export async function setRemoteModel(
  store: ModelStore,
  model: Model,
): Promise<void> {
  if (!model.serverId || !model.remoteModelId) {
    throw new Error('Model is missing remote configuration');
  }

  store.pendingModelId = model.id;

  // Release any existing context (local or remote)
  await store.releaseContext();

  const {apiKey, server} = await store
    .resolveRemoteServer(model.serverId)
    .catch(error => {
      // The released model is gone; do not leave it shown as loaded.
      store.dropStaleActiveModel();
      throw error;
    });

  const serverType = toServerType(server.serverType);
  const hasRouter = profileFor(serverType).hasRouter;
  const binding = {
    modelId: model.id,
    serverId: model.serverId,
    remoteModelId: model.remoteModelId,
    url: server.url,
    serverType,
  };
  const endpoint = {
    url: server.url,
    remoteModelId: model.remoteModelId,
    apiKey,
    timeoutMs: server.requestTimeoutMs,
    serverType,
  };

  runInAction(() => {
    store.engine = hasRouter
      ? new OpenAICompletionEngine(endpoint, {
          ensureReady: (signal, options) =>
            routerStore.ensureReady(binding, signal, options),
        })
      : new OpenAICompletionEngine(endpoint);
    store.activeRemoteBinding = binding;
    store.setActiveModel(model.id);
    // Do NOT set lastUsedModelId for remote models -- server may be offline on next launch
  });

  serverStore
    .fetchRemoteModelCaps(model.serverId, model.remoteModelId, apiKey)
    .catch(() => {});
  if (hasRouter) {
    routerStore
      .ensureLoaded(model.serverId, model.remoteModelId)
      .catch(() => {});
  }
}

export async function resolveRemoteServer(
  store: ModelStore,
  serverId: string,
): Promise<{apiKey: string | undefined; server: ServerConfig}> {
  const apiKey = await serverStore.getApiKey(serverId);
  const server = serverStore.servers.find(s => s.id === serverId);
  if (!server) {
    throw new Error('Server not found');
  }
  return {apiKey, server};
}

/**
 * Public method that routes model selection to the appropriate handler.
 * All callsites should use selectModel() instead of initContext() directly.
 * - Remote models: calls setRemoteModel()
 * - Local models: calls initContext()
 */
export async function selectModel(
  store: ModelStore,
  model: Model,
): Promise<void> {
  if (model.origin === ModelOrigin.REMOTE) {
    await store.setRemoteModel(model);
  } else {
    await store.initContext(model);
  }
}

/**
 * Starts a completion with one or more images
 * @param params - Completion parameters including image paths
 * @returns Promise<void>
 */
export async function startImageCompletion(
  store: ModelStore,
  params: {
    prompt: string;
    image_path?: string; // For backward compatibility
    image_paths?: string[]; // New parameter for multiple images
    systemMessage?: string;
    onToken?: (token: string) => void;
    onComplete?: (text: string) => void;
    onError?: (error: Error) => void;
  },
): Promise<void> {
  if (!store.context) {
    throw new Error('No model context available');
  }

  // Check if multimodal is enabled
  if (!store.isMultimodalActive) {
    throw new Error('Multimodal is not enabled for this model');
  }

  const lease = store.tryAcquireGeneration();
  if (!lease) {
    return;
  }
  const context = store.context;
  const onAbort = () => stopQuietly(() => context.stopCompletion());

  runInAction(() => {
    store.inferencing = true;
    store.isStreaming = false;
  });

  try {
    // Handle both single image_path and multiple image_paths
    let imagePaths: string[] = [];

    if (params.image_paths && params.image_paths.length > 0) {
      // Use the provided image_paths array
      imagePaths = [...params.image_paths];
    } else if (params.image_path) {
      // Backward compatibility: convert single image_path to array
      imagePaths = [params.image_path];
    }

    if (imagePaths.length === 0) {
      throw new Error('No images provided for multimodal completion');
    }

    // Process all image paths to handle file:// prefix
    const processedImagePaths = imagePaths.map(path =>
      path.startsWith('file://')
        ? Platform.OS === 'ios'
          ? path.substring(7) // iOS: remove 'file://'
          : path // Android: keep as is
        : path,
    );

    // Create a system message if provided
    const systemMessage = params.systemMessage?.trim()
      ? {
          role: 'system',
          content: params.systemMessage,
        }
      : undefined;

    // Create a user message with text and all images
    const userMessage = {
      role: 'user',
      content: [
        {
          type: 'text',
          text: params.prompt,
        },
        // Add all images to the content array
        ...processedImagePaths.map(path => ({
          type: 'image_url',
          image_url: {url: path},
        })),
      ],
    };

    // Start the completion
    runInAction(() => {
      store.isStreaming = true;
    });

    const completionParams =
      await chatSessionRepository.getGlobalCompletionSettings();
    if (lease.signal.aborted) {
      return;
    }
    const stopWords = toJS(store.activeModel?.stopWords);

    // Create completion params with app-specific properties
    const messages = systemMessage
      ? [systemMessage, userMessage]
      : [userMessage];
    const completionParamsWithAppProps = {
      ...completionParams,
      messages: messages,
      stop: stopWords,
    } as CompletionParams;

    // Strip app-specific properties before passing to llama.rn
    const cleanCompletionParams = toApiCompletionParams(
      completionParamsWithAppProps,
    );

    const completionPromise = context.completion(
      cleanCompletionParams,
      data => {
        if (data.token) {
          loadSentinel.disarm();
          params.onToken?.(data.token);
        }
      },
    );
    lease.signal.addEventListener('abort', onAbort, {once: true});
    const result = await completionPromise;

    params.onComplete?.(result.text);
  } catch (error) {
    console.error('Error in multi-image completion:', error);
    params.onError?.(error instanceof Error ? error : new Error(String(error)));
  } finally {
    lease.signal.removeEventListener('abort', onAbort);
    runInAction(() => {
      store.inferencing = false;
      store.isStreaming = false;
    });
    lease.end();
  }
}
