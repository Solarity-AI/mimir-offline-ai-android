import {
  AppState,
  AppStateStatus,
  DeviceEventEmitter,
  Platform,
} from 'react-native';
import 'react-native-get-random-values';
import {makePersistable} from 'mobx-persist-store';
import {
  compareStructural,
  computed,
  makeAutoObservable,
  runInAction,
} from 'mobx';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {ContextParams, LlamaContext} from 'llama.rn';
import {
  CompletionParams,
  type CompletionTimings,
  CompletionEngine,
} from '../utils/completionTypes';
import {uiStore} from '.';
import {serverStore} from './ServerStore';
import {GenerationSlot, type GenerationLease} from './generationLease';
import {draftCacheDefaults, effectiveDraftModeOf} from './draftResolution';
import {checkGpuSupport} from '../utils/deviceCapabilities';
import {resolveDeviceSelection} from '../utils/deviceSelection';
import {filterProjectionModels} from '../utils';
import {
  joinPairDownloads,
  type ActiveDownload,
} from '../utils/recommendedModels';
import {migrateHubRecord} from '../utils/hf';
import {isDraftOnlyModel} from '../utils/mtp';
import {
  classifyGGUFModel,
  isNonChatModel,
  isStandaloneChatModel,
} from '../utils/ggufClassification';
import type {OnboardingPalModelEntry} from './onboarding/onboardingPals';
import {downloadManager} from '../services/downloads';
import {
  FlaggedFile,
  MigrationCandidate,
  isModelFolderSupported,
} from '../services/modelFolder';
import {
  CrashRecovery,
  type LoadStats,
  withAnswer,
} from '../services/capability';
import {
  DeviceRules,
  DeviceSignals,
  RuleCandidate,
  RuleDraft,
  Tier,
} from '../services/deviceRules/types';
import {
  CacheType,
  ChatTemplateConfig,
  ContextInitParams,
  DraftConfig,
  HuggingFaceModel,
  Model,
  ModelFile,
  ModelOrigin,
  ModelType,
  RemoteSessionBinding,
  ServerConfig,
} from '../utils/types';
import type {Samplers} from '../utils/samplerParams';
import {ErrorState, createErrorState} from '../utils/errors';
import {
  getCpuInfo,
  legacyThreadCount,
  resolveThreadDefault,
} from '../utils/deviceCapabilities';
import {ReasoningCapability} from '../utils/reasoningCapability';
import {samplerDefaultsFor} from '../utils/remoteCaps';
import {resolveModelCaps} from '../utils/modelCaps';
import type {CapabilityEnv, ModelCapabilityView} from '../utils/modelCaps';
import {resolveUseMmap} from '../utils/memorySettings';
import {vtrace} from '../utils/voiceTrace';
import {
  CURRENT_CONTEXT_INIT_PARAMS_VERSION,
  createDefaultContextInitParams,
  migrateContextInitParams,
} from '../utils/contextInitParamsVersions';
import {defaultFlashAttnType} from '../utils/flashAttnCompatibility';
import {
  MemoryChange,
  MemoryEstimateSettings,
  MemoryVerdict,
  stateCacheBudgetMb,
} from '../utils/memoryEstimator';
import * as catalog from './model/catalog';
import * as projection from './model/projection';
import * as folder from './model/folder';
import * as download from './model/download';
import * as memory from './model/memory';
import type {MemoryShortfall, PlannedLoad} from './model/memory';
import * as load from './model/load';

// Bump when the migration logic that re-merges the persisted model list
// changes. Crossing this version runs the one-time prune-and-reconcile.
export const MODEL_LIST_VERSION = 15;

export const THREAD_DEFAULT_VERSION = 2;

/**
 * Factory function to create a Model object for a remote model from an OpenAI-compatible server.
 * Fills all required Model fields with sensible defaults.
 */
function createRemoteModel(params: {
  serverId: string;
  serverName: string;
  remoteModelId: string;
  modelName: string;
}): Model {
  const emptyChatTemplate = {
    name: '',
    addBosToken: false,
    addEosToken: false,
    bosToken: '',
    eosToken: '',
    chatTemplate: '',
    addGenerationPrompt: false,
  };
  return {
    id: `${params.serverId}/${params.remoteModelId}`,
    name: params.modelName,
    author: params.serverName,
    origin: ModelOrigin.REMOTE,
    isDownloaded: true,
    isLocal: false,
    size: 0,
    params: 0,
    downloadUrl: '',
    hfUrl: '',
    progress: 0,
    filename: '',
    defaultChatTemplate: emptyChatTemplate,
    chatTemplate: emptyChatTemplate,
    defaultStopWords: [],
    stopWords: [],
    defaultCompletionSettings: {} as CompletionParams,
    completionSettings: {} as CompletionParams,
    serverId: params.serverId,
    serverName: params.serverName,
    remoteModelId: params.remoteModelId,
  };
}

/**
 * The state of the models, in 1 store. The code that works on it is in
 * `./model/`, by concern: catalog, projection, folder, download, memory and
 * load. A method that only calls one of those files is documented there.
 *
 * Members without `private` can be there for those files only. Screens and
 * other stores use the ones they already use.
 */
export class ModelStore {
  models: Model[] = [];
  version: number | undefined = undefined; // Persisted version
  // The default thread rule n_threads was last reconciled with; undefined
  // before the fast-core rule.
  threadDefaultVersion: number | undefined = undefined;
  deviceTier: Tier | null = null; // resolved device classification
  rulesVersion: string | null = null; // provenance of the preset list

  /**
   * Returns standalone chat models for display (projectors, draft helpers,
   * imatrix/engram helpers and secondary shards are never offered as standalone
   * chat models — they live in `addonModels` and attach to their parent model).
   */
  get displayModels(): Model[] {
    return [
      ...filterProjectionModels(this.models).filter(m => !isNonChatModel(m)),
      ...this.remoteModels,
    ];
  }

  /**
   * Non-chat add-ons (vision projectors, speculative drafts, other helpers)
   * kept as add-ons of their parent models rather than standalone chat models.
   */
  get addonModels(): Model[] {
    return this.models.filter(m => isNonChatModel(m));
  }

  appState: AppStateStatus = AppState.currentState as AppStateStatus;
  useAutoRelease: boolean = true;
  // UI loading state - true during model load/release transitions
  isContextLoading: boolean = false;
  loadingModel: Model | undefined = undefined;

  // Unified context initialization parameters
  contextInitParams: ContextInitParams = createDefaultContextInitParams();

  max_threads: number = 4; // Will be set in constructor

  // Thread count for the next loads instead of n_threads; never persisted.
  // The adb-only background proof sets it: a locked phone may allow the app
  // fewer CPUs than n_threads, and llama threads that outnumber the allowed
  // CPUs spin-wait on each other until generation all but stops (#124).
  threadOverride: number | undefined = undefined;

  activeModelId: string | undefined = undefined;

  // Flag to track if multimodal is currently active
  isMultimodalActive: boolean = false;
  activeProjectionModelId: string | undefined = undefined;

  // Track initialization settings for the active context
  activeContextSettings: ContextInitParams | undefined = undefined;

  context: LlamaContext | undefined = undefined;

  // Keep a failed release reachable for retry, outside the active chat.
  pendingRelease?: LlamaContext;

  engine: CompletionEngine | undefined = undefined;

  activeRemoteBinding: RemoteSessionBinding | undefined = undefined;

  postCompletionProbeFor: RemoteSessionBinding | undefined = undefined;

  lastUsedModelId: string | undefined = undefined;

  // Auto-release tracking (persistent)
  wasAutoReleased: boolean = false;
  lastAutoReleasedModelId: string | undefined = undefined;
  // Runtime-only: the flags above were set by this process, not inherited
  // from the last one (which may have died in a model load).
  autoReleasedHere = false;
  backgroundVisit = 0;

  // System UI protection (runtime)
  autoReleaseDisabledReasons = new Set<string>();

  MIN_CONTEXT_SIZE = 200;

  inferencing: boolean = false;
  isStreaming: boolean = false;

  // The in-flight chat run or VideoPal completion; release aborts it and
  // waits for it to end before freeing the context.
  generationSlot = new GenerationSlot();
  isReleasingContext = false;

  // Mutex to serialize model load/release operations to prevent memory leaks
  contextOperationMutex: Promise<void> = Promise.resolve();

  // Last requested model ID - enables "last one wins" during rapid switching
  pendingModelId: string | null = null;

  // Model loads still running (initContext, or an owed auto-release reload
  // that has not reached initContext yet), so a send can wait for one.
  loadsInFlight = new Set<Promise<void>>();

  // Recovered local-model paths awaiting persistence. resolveLocalModelPath
  // collects (model -> re-anchored path) here instead of writing each one in
  // its own runInAction; a container change invalidates every local path at
  // once, so the batch flush turns N full store serializations into one.
  // Not in the persist list, so it is never serialized itself.
  pendingLocalPathRecoveries: Map<Model, string> = new Map();

  // When true, the e2e benchmark runner owns the native context lifecycle.
  // Other callers (ChatView auto-load, selectModel, initContext) must defer
  // to keep the matrix's per-cell devices/n_gpu_layers from being shadowed
  // by an in-flight init that started before the matrix could configure them.
  // Runtime-only; not persisted.
  benchmarkActive: boolean = false;

  downloadError: ErrorState | null = null;
  modelLoadError: ErrorState | null = null;

  // Memory calibration variables (persisted)
  // Updated at app startup and after model release
  availableMemoryCeiling: number | undefined = undefined;
  // Updated after successful model load using GGUF estimator
  largestSuccessfulLoad: number | undefined = undefined;
  // Load time and answer speed of each model on this phone.
  loadStats: LoadStats[] = [];
  // Estimated memory of the loaded local context; undefined when none.
  loadedModelBytes: number | undefined = undefined;
  // Projection models orphaned by the vision heal, awaiting deletion; drained
  // every launch (see drainPendingProjectionCleanup).
  pendingProjectionCleanupIds: string[] = [];

  /**
   * The visible models folder (Android 11+): migration progress, the last
   * scan and the files it flagged. Runtime-only; rebuilt on every start.
   */
  libraryReady = false;
  lastLoadCrash = false;
  modelFolder: {
    path?: string;
    relativePath?: string;
    folderGranted: boolean;
    modelsFolderGranted?: boolean;
    busy: boolean;
    progress?: {
      phase: string;
      index: number;
      total: number;
      name: string;
      bytes?: number;
      totalBytes?: number;
    };
    lastMigration?: {moved: number; waiting: number};
    totalBytes: number;
    modelCount: number;
    flagged: FlaggedFile[];
  } = {
    folderGranted: false,
    busy: false,
    totalBytes: 0,
    modelCount: 0,
    flagged: [],
  };

  // Paths a scan flagged as broken: never marked downloaded, never loaded.
  blockedModelPaths: Set<string> = new Set();

  constructor() {
    makeAutoObservable<
      ModelStore,
      | 'postCompletionProbeFor'
      | 'generationSlot'
      | 'isReleasingContext'
      | 'loadsInFlight'
      | 'autoReleasedHere'
      | 'blockedModelPaths'
    >(this, {
      postCompletionProbeFor: false,
      generationSlot: false,
      isReleasingContext: false,
      loadsInFlight: false,
      autoReleasedHere: false,
      isGenerationBusy: false,
      blockedModelPaths: false,
      activeModel: computed,
      activeModelCaps: computed({equals: compareStructural}),
      activeSamplerDefaults: computed,
      contextId: computed,
      memoryEstimateSettings: computed,
      remoteModels: computed,
      activeDownloads: computed,
    });
    makePersistable(this, {
      name: 'ModelStore',
      properties: [
        'models',
        'version',
        'threadDefaultVersion',
        'deviceTier',
        'rulesVersion',
        'useAutoRelease',
        'contextInitParams',
        'lastUsedModelId',
        'wasAutoReleased',
        'lastAutoReleasedModelId',
        'availableMemoryCeiling',
        'largestSuccessfulLoad',
        'loadStats',
        'pendingProjectionCleanupIds',
      ],
      storage: AsyncStorage,
    }).then(async () => {
      this.migrateSavedContextInitParams();
      this.migrateSavedHubRecords();
      await this.initializeThreadCount();
      try {
        await this.initializeStore();
      } finally {
        runInAction(() => {
          this.libraryReady = true;
        });
      }
    });

    this.setupAppStateListener();

    // Set up download manager callbacks
    downloadManager.setCallbacks({
      onProgress: (modelId, progress) => {
        const model = this.models.find(m => m.id === modelId);
        if (model) {
          runInAction(() => {
            model.progress = progress.progress;
            model.downloadSpeed = `${progress.speed} ${uiStore.l10n.common.downloadETA}: ${progress.eta}`;
          });
        }
      },
      onComplete: async modelId => {
        const model = this.models.find(m => m.id === modelId);
        if (model) {
          runInAction(() => {
            model.progress = 100;
            model.isDownloaded = true;
          });

          if (isModelFolderSupported()) {
            const path = await this.getModelFullPath(model).catch(
              () => undefined,
            );
            if (path) {
              await this.writeModelSidecar(model, path);
            }
          }

          // Fetch and persist GGUF metadata after download completes
          // Skip for projection models (CLIP) - they have different metadata structure
          if (model.modelType !== ModelType.PROJECTION) {
            await this.fetchAndPersistGGUFMetadata(model);
          }
        }
      },
      onError: (modelId, error, keptProgress) => {
        console.error('Download error for model', modelId, error);
        const model = this.models.find(m => m.id === modelId);
        if (model) {
          runInAction(() => {
            model.progress = keptProgress ?? 0;
            model.isDownloaded = false;
          });
        }

        const errorState = createErrorState(error, 'download', 'huggingface', {
          modelId,
        });

        runInAction(() => {
          this.downloadError = errorState;
        });
      },
    });
  }

  /**
   * Brings saved load settings up to the current version. Without this an
   * updated install kept its old settings (on Android: no mmap, weight repack
   * and a 2048 context), so the 2.4 memory defaults never reached it (#119).
   */
  migrateSavedContextInitParams() {
    if (
      this.contextInitParams.version === CURRENT_CONTEXT_INIT_PARAMS_VERSION
    ) {
      return;
    }
    runInAction(() => {
      this.contextInitParams = migrateContextInitParams(this.contextInitParams);
    });
  }

  /** Moves saved hub records to the hub's own structure (#687). */
  migrateSavedHubRecords() {
    runInAction(() => {
      for (const model of this.models) {
        if (model.hfModel) {
          model.hfModel = migrateHubRecord(model.hfModel);
        }
      }
    });
  }

  private async initializeThreadCount() {
    const cpuInfo = await getCpuInfo();
    runInAction(() => {
      const cores = cpuInfo?.cores || 4;
      this.max_threads = cores;
      if (this.threadDefaultVersion === THREAD_DEFAULT_VERSION) {
        return;
      }
      const isFreshInstall =
        this.version === undefined && this.threadDefaultVersion === undefined;
      if (!isFreshInstall && !cpuInfo) {
        return;
      }
      const {threads, settled} = resolveThreadDefault(
        cores,
        cpuInfo?.cpuMaxFreqsKhz,
        cpuInfo?.cpuCapacities,
        Platform.OS,
      );
      // An install still on the previous default is treated as untouched
      // and moves once; any other value is the user's.
      if (
        isFreshInstall ||
        this.contextInitParams.n_threads === legacyThreadCount(cores)
      ) {
        this.contextInitParams = {
          ...this.contextInitParams,
          n_threads: threads,
        };
      }
      if (cpuInfo && settled) {
        this.threadDefaultVersion = THREAD_DEFAULT_VERSION;
      }
    });
  }

  setNThreads = (n_threads: number) => {
    runInAction(() => {
      this.contextInitParams = {
        ...this.contextInitParams,
        n_threads,
      };
    });
  };

  setCacheTypeK = (cache_type: CacheType) => {
    runInAction(() => {
      // Only allow changing cache type if flash attention is enabled
      // Support both old flash_attn and new flash_attn_type
      const flashAttnEnabled =
        this.contextInitParams.flash_attn ||
        (this.contextInitParams.flash_attn_type &&
          this.contextInitParams.flash_attn_type !== 'off');

      if (flashAttnEnabled) {
        this.contextInitParams = {
          ...this.contextInitParams,
          cache_type_k: cache_type,
        };
      }
    });
  };

  setCacheTypeV = (cache_type: CacheType) => {
    runInAction(() => {
      // Only allow changing cache type if flash attention is enabled
      // Support both old flash_attn and new flash_attn_type
      const flashAttnEnabled =
        this.contextInitParams.flash_attn ||
        (this.contextInitParams.flash_attn_type &&
          this.contextInitParams.flash_attn_type !== 'off');

      if (flashAttnEnabled) {
        this.contextInitParams = {
          ...this.contextInitParams,
          cache_type_v: cache_type,
        };
      }
    });
  };

  setNBatch = (n_batch: number) => {
    runInAction(() => {
      this.contextInitParams = {
        ...this.contextInitParams,
        n_batch,
      };
    });
  };

  setNUBatch = (n_ubatch: number) => {
    runInAction(() => {
      this.contextInitParams = {
        ...this.contextInitParams,
        n_ubatch,
      };
    });
  };

  setNContext = (n_ctx: number) => {
    runInAction(() => {
      this.contextInitParams = {
        ...this.contextInitParams,
        n_ctx,
      };
    });
  };

  setNGPULayers = (n_gpu_layers: number) => {
    runInAction(() => {
      this.contextInitParams = {
        ...this.contextInitParams,
        n_gpu_layers,
      };
    });
  };

  setImageMaxTokens = (image_max_tokens: number) => {
    runInAction(() => {
      this.contextInitParams = {
        ...this.contextInitParams,
        image_max_tokens,
      };
    });
  };

  setUseMlock = (use_mlock: boolean) => {
    runInAction(() => {
      this.contextInitParams = {
        ...this.contextInitParams,
        use_mlock,
      };
    });
  };

  setUseMmap = (use_mmap: 'true' | 'false' | 'smart') => {
    runInAction(() => {
      this.contextInitParams = {
        ...this.contextInitParams,
        use_mmap,
      };
    });
  };

  setNoExtraBufts = (no_extra_bufts: boolean) => {
    runInAction(() => {
      this.contextInitParams = {
        ...this.contextInitParams,
        no_extra_bufts,
      };
    });
  };

  setSpeculativeEnabled = (speculativeEnabled: boolean) => {
    runInAction(() => {
      this.contextInitParams = {
        ...this.contextInitParams,
        speculativeEnabled,
      };
    });
  };

  setSelectedDraftModel = (selectedDraftModelId?: string) => {
    runInAction(() => {
      this.contextInitParams = {
        ...this.contextInitParams,
        selectedDraftModelId,
      };
    });
  };

  setSpecDraftNGpuLayers = (spec_draft_n_gpu_layers: number) => {
    runInAction(() => {
      this.contextInitParams = {
        ...this.contextInitParams,
        spec_draft_n_gpu_layers,
      };
    });
  };

  setSpecDraftCacheTypeK = (spec_draft_cache_type_k: CacheType) => {
    runInAction(() => {
      this.contextInitParams = {
        ...this.contextInitParams,
        spec_draft_cache_type_k,
      };
    });
  };

  setSpecDraftCacheTypeV = (spec_draft_cache_type_v: CacheType) => {
    runInAction(() => {
      this.contextInitParams = {
        ...this.contextInitParams,
        spec_draft_cache_type_v,
      };
    });
  };

  /**
   * Get effective context initialization parameters with constraints applied
   * This is the unified method that replaces both getEffectiveBatchValues and getEffectiveInitSettings
   */
  getEffectiveContextInitParams = async (
    filePath?: string,
    draftConfig?: DraftConfig,
  ): Promise<Omit<ContextParams, 'model'>> => {
    // Apply batch constraints
    const effectiveContext = this.contextInitParams.n_ctx;
    const effectiveBatch = Math.min(
      this.contextInitParams.n_batch,
      effectiveContext,
    );
    const effectiveUBatch = Math.min(
      this.contextInitParams.n_ubatch,
      effectiveBatch,
    );

    // Resolve the effective use_mmap value based on the setting
    const currentUseMmap = this.contextInitParams.use_mmap;
    let effectiveUseMmap: boolean;

    if (currentUseMmap === 'smart') {
      // Handle 'smart' option consistently even when filePath is omitted.
      effectiveUseMmap = await resolveUseMmap('smart', filePath ?? '');
    } else if (currentUseMmap === 'true') {
      effectiveUseMmap = true;
    } else if (currentUseMmap === 'false') {
      effectiveUseMmap = false;
    } else {
      // Default fallback
      effectiveUseMmap = true;
    }

    const mode = draftConfig?.mode ?? 'off';
    const speculative = mode !== 'off';

    const flash_attn_type =
      this.contextInitParams.flash_attn_type ?? defaultFlashAttnType(mode);

    // Build the params object, filtering out undefined values
    const params: Partial<Omit<ContextParams, 'model'>> = {
      n_ctx: effectiveContext,
      n_batch: effectiveBatch,
      n_ubatch: effectiveUBatch,
      n_threads: this.threadOverride ?? this.contextInitParams.n_threads,
      flash_attn_type, // NEW: replaces flash_attn boolean
      cache_type_k: this.contextInitParams.cache_type_k,
      cache_type_v: this.contextInitParams.cache_type_v,
      n_gpu_layers: this.contextInitParams.n_gpu_layers ?? 99,
      devices: this.contextInitParams.devices?.slice(),
      kv_unified: this.contextInitParams.kv_unified ?? true, // NEW (default true!)
      n_parallel: this.contextInitParams.n_parallel ?? 1, // NEW (1 for blocking mode only)
      use_mlock: this.contextInitParams.use_mlock,
      use_mmap: effectiveUseMmap,
      no_extra_bufts: this.contextInitParams.no_extra_bufts,
      state_cache_budget_mb: stateCacheBudgetMb(this.deviceTier),
    };

    if (speculative) {
      // llama.rn's speculative type set stays empty without spec_type — nothing engages.
      params.spec_type = 'draft-mtp';

      // llama.rn throws on spec_draft_n_max <= 0 with DRAFT_MTP.
      params.spec_draft_n_max =
        this.contextInitParams.spec_draft_n_max !== undefined
          ? Math.max(1, this.contextInitParams.spec_draft_n_max)
          : undefined;
      params.spec_draft_n_min = this.contextInitParams.spec_draft_n_min;
      params.spec_draft_p_min = this.contextInitParams.spec_draft_p_min;
      params.spec_draft_p_split = this.contextInitParams.spec_draft_p_split;

      const cacheDefaults = draftCacheDefaults(mode, flash_attn_type === 'on');
      params.spec_draft_cache_type_k =
        this.contextInitParams.spec_draft_cache_type_k ?? cacheDefaults.k;
      // With flash attention explicitly off a quantized draft V cache can
      // never load (llama.cpp hard-refuses it) — clamp even an explicit pick.
      const draftV =
        this.contextInitParams.spec_draft_cache_type_v ?? cacheDefaults.v;
      params.spec_draft_cache_type_v =
        flash_attn_type === 'off' && draftV !== CacheType.F16
          ? CacheType.F16
          : draftV;

      if (draftConfig?.mode === 'paired') {
        params.model_draft = draftConfig.resolvedDraftPath;
        params.is_model_draft_asset = false;
        params.spec_draft_n_gpu_layers =
          this.contextInitParams.spec_draft_n_gpu_layers ?? 99;
      } else {
        params.spec_draft_n_gpu_layers =
          this.contextInitParams.spec_draft_n_gpu_layers;
      }
    }

    Object.assign(
      params,
      await resolveDeviceSelection({
        devices: params.devices,
        n_gpu_layers: params.n_gpu_layers,
      }),
    );

    // Remove undefined values from the params object
    return Object.fromEntries(
      Object.entries(params).filter(([_, value]) => value !== undefined),
    ) as Omit<ContextParams, 'model'>;
  };

  // Legacy methods for backward compatibility

  /** @deprecated Use getEffectiveContextInitParams instead */
  getEffectiveBatchValues = () => {
    const effectiveContext = this.contextInitParams.n_ctx;
    const effectiveBatch = Math.min(
      this.contextInitParams.n_batch,
      effectiveContext,
    );
    const effectiveUBatch = Math.min(
      this.contextInitParams.n_ubatch,
      effectiveBatch,
    );

    return {
      n_ctx: effectiveContext,
      n_batch: effectiveBatch,
      n_ubatch: effectiveUBatch,
    };
  };

  /** @deprecated Use getEffectiveContextInitParams instead */
  getEffectiveInitSettings = async (
    filePath?: string,
  ): Promise<Omit<ContextParams, 'model'>> => {
    return this.getEffectiveContextInitParams(filePath);
  };

  /** @deprecated Use getEffectiveBatchValues instead */
  getEffectiveValues = () => {
    return this.getEffectiveBatchValues();
  };

  healDraftVisionClassification = () =>
    catalog.healDraftVisionClassification(this);
  isUpgradeableToVision = (model: Model): boolean =>
    catalog.isUpgradeableToVision(this, model);
  markAsVision = (
    model: Model,
    searchFields?: Pick<
      Model,
      | 'compatibleProjectionModels'
      | 'defaultProjectionModel'
      | 'hfModel'
      | 'hfModelFile'
    >,
    enableVision?: boolean,
  ) => catalog.markAsVision(this, model, searchFields, enableVision);
  healShadowedVisionClassification = () =>
    catalog.healShadowedVisionClassification(this);
  drainPendingProjectionCleanup = () =>
    projection.drainPendingProjectionCleanup(this);
  relocateLegacyPresetFiles = () => folder.relocateLegacyPresetFiles(this);
  initializeStore = () => catalog.initializeStore(this);
  raiseCeilingToTotalMemoryLine = () =>
    memory.raiseCeilingToTotalMemoryLine(this);
  candidateToPair = (
    candidate: RuleCandidate,
  ): {hfModel: HuggingFaceModel; modelFile: ModelFile} =>
    catalog.candidateToPair(this, candidate);
  draftToStub = (draft: RuleDraft): Model => catalog.draftToStub(this, draft);
  resolvePresetModels = (rules: DeviceRules, signals: DeviceSignals): Model[] =>
    catalog.resolvePresetModels(this, rules, signals);
  resolvePresets = (): Promise<Model[]> => catalog.resolvePresets(this);
  upgradeToFetchedRules = (): Promise<void> =>
    catalog.upgradeToFetchedRules(this);
  reconcilePresets = (presets: Model[]) =>
    catalog.reconcilePresets(this, presets);
  mergeModelLists = (presets?: Model[]) =>
    catalog.mergeModelLists(this, presets);

  setupAppStateListener = () => {
    AppState.addEventListener('change', this.handleAppStateChange);
    DeviceEventEmitter.addListener('MimirMemoryPressure', () => {
      this.handleMemoryPressure().catch(error => {
        console.warn('Could not release the idle model', error);
      });
    });
  };

  // Auto-release management methods
  disableAutoRelease = (reason: string) => {
    this.autoReleaseDisabledReasons.add(reason);
    console.log(
      `Auto-release disabled: ${reason}`,
      Array.from(this.autoReleaseDisabledReasons),
    );
  };

  enableAutoRelease = (reason: string) => {
    this.autoReleaseDisabledReasons.delete(reason);
    console.log(
      `Auto-release enabled: ${reason}`,
      Array.from(this.autoReleaseDisabledReasons),
    );
  };

  get isAutoReleaseEnabled() {
    return this.useAutoRelease && this.autoReleaseDisabledReasons.size === 0;
  }

  markAutoReleased = (modelId: string) => load.markAutoReleased(this, modelId);
  clearAutoReleaseFlags = () => load.clearAutoReleaseFlags(this);
  checkAndReloadAutoReleasedModel = () =>
    load.checkAndReloadAutoReleasedModel(this);
  restoreAutoReleasedModel = () => load.restoreAutoReleasedModel(this);
  beginLoad = (): (() => void) => load.beginLoad(this);
  dropStaleActiveModel = () => load.dropStaleActiveModel(this);
  settleShownModel = () => load.settleShownModel(this);
  handleMemoryPressure = () => load.handleMemoryPressure(this);
  handleAppStateChange = (nextAppState: AppStateStatus) =>
    load.handleAppStateChange(this, nextAppState);
  probeSessionCapsIfUnanswered = (): boolean =>
    load.probeSessionCapsIfUnanswered(this);
  reprobeRemoteCapsAfterCompletion = (): void =>
    load.reprobeRemoteCapsAfterCompletion(this);
  reinitializeContext = () => load.reinitializeContext(this);
  getModelFullPath = (model: Model): Promise<string> =>
    folder.getModelFullPath(this, model);
  resolveInModelFolder = (
    canonicalPrivatePath: string,
    privatePaths: string[],
  ): Promise<string> =>
    folder.resolveInModelFolder(this, canonicalPrivatePath, privatePaths);
  migrationCandidateFor = (model: Model): Promise<MigrationCandidate> =>
    folder.migrationCandidateFor(this, model);
  resolveLocalModelPath = (model: Model): Promise<string> =>
    folder.resolveLocalModelPath(this, model);
  flushPendingLocalPathRecoveries = () =>
    folder.flushPendingLocalPathRecoveries(this);
  checkFileExists(model: Model) {
    return folder.checkFileExists(this, model);
  }

  refreshDownloadStatuses = () => folder.refreshDownloadStatuses(this);
  initializeDownloadStatus = () => folder.initializeDownloadStatus(this);
  withModelFolderTask = <T>(task: () => Promise<T>): Promise<T | undefined> =>
    folder.withModelFolderTask(this, task);
  writeModelSidecar = (model: Model, path: string) =>
    folder.writeModelSidecar(this, model, path);
  migrateModelsToVisibleFolder = () =>
    folder.migrateModelsToVisibleFolder(this);
  rescanModelFolder = (options?: {
    fullCheck?: boolean;
    importForeign?: boolean | 'models';
  }) => folder.rescanModelFolder(this, options);
  removeModelSidecar = (filePath: string) =>
    folder.removeModelSidecar(this, filePath);
  openModelFolder = (): Promise<boolean> => folder.openModelFolder();
  shareModelFile = (model: Model): Promise<boolean> =>
    folder.shareModelFile(this, model);
  grantModelFolder = (): Promise<boolean> => folder.grantModelFolder(this);
  startModelFolder = () => folder.startModelFolder(this);
  removeInvalidLocalModels = () => folder.removeInvalidLocalModels(this);
  _downloadProjectionModelIfNeeded = (model: Model) =>
    download._downloadProjectionModelIfNeeded(this, model);
  _downloadDraftModelIfNeeded = (model: Model) =>
    download._downloadDraftModelIfNeeded(this, model);
  checkSpaceAndDownload = (modelId: string) =>
    download.checkSpaceAndDownload(this, modelId);
  cancelDownload = (modelId: string) => download.cancelDownload(this, modelId);

  get isDownloading() {
    return (modelId: string) => downloadManager.isDownloading(modelId);
  }

  getDownloadProgress = (modelId: string) =>
    download.getDownloadProgress(this, modelId);

  /**
   * Reactive list of in-flight downloads, 1 per model: a catalog model and its
   * projector are 1 entry. Each entry carries the Model object
   * plus the latest formatted progress strings so observers can render a
   * banner / sheet / list row without re-deriving anything per frame. A file
   * that is not in the model list, like the search model, is not in here.
   */
  get activeDownloads(): ActiveDownload[] {
    return joinPairDownloads(
      downloadManager.activeJobs
        .filter(job => this.models.some(({id}) => id === job.model.id))
        .map(job => ({
          modelId: job.model.id,
          model: job.model,
          progress: job.state.progress?.progress ?? 0,
          bytesDownloaded: job.state.progress?.bytesDownloaded ?? 0,
          bytesTotal: job.state.progress?.bytesTotal ?? 0,
          speedLabel: job.state.progress?.speed ?? '',
          etaLabel: job.state.progress?.eta ?? '',
        })),
      this.models,
    );
  }

  removeModelFromList = (model: Model): boolean =>
    catalog.removeModelFromList(this, model);
  deleteModel = (model: Model) => download.deleteModel(this, model);

  forgetLoadStats(modelId: string) {
    this.loadStats = this.loadStats.filter(entry => entry.modelId !== modelId);
  }

  /** Keep the speed of a finished answer with the loaded model's settings. */
  recordAnswerSpeed = (timings: CompletionTimings | undefined): void => {
    // A server's speed says nothing about this phone.
    if (!this.activeModelId || !this.context || this.activeRemoteBinding) {
      return;
    }
    this.loadStats = withAnswer(this.loadStats, this.activeModelId, timings);
  };

  prepareMetadataForCheck = (model: Model): Promise<Model> =>
    catalog.prepareMetadataForCheck(this, model);
  fetchAndPersistGGUFMetadata = (model: Model) =>
    catalog.fetchAndPersistGGUFMetadata(this, model);
  readHasTrunk = (
    model: Model,
    filePath: string,
    modelInfo: object,
  ): Promise<boolean | undefined> =>
    catalog.readHasTrunk(this, model, filePath, modelInfo);
  loadMissingGGUFMetadata = () => catalog.loadMissingGGUFMetadata(this);
  resolveMultimodalConfig = (
    model: Model,
    mmProjPath?: string,
  ): Promise<{
    isMultimodalInit: boolean;
    resolvedMmProjPath?: string;
    projectionModel?: Model;
  }> => load.resolveMultimodalConfig(this, model, mmProjPath);
  resolveDraftConfig = (model: Model): Promise<DraftConfig> =>
    load.resolveDraftConfig(this, model);

  get effectiveDraftMode(): DraftConfig['mode'] {
    return effectiveDraftModeOf(this);
  }

  get effectiveDraftCacheDefaults(): {k: CacheType; v: CacheType} {
    return draftCacheDefaults(
      this.effectiveDraftMode,
      this.contextInitParams.flash_attn_type === 'on',
    );
  }

  checkMemoryAndConfirm = (
    model: Model,
    isMultimodalInit: boolean,
    projectionModel?: Model,
    draftModel?: Model,
    memoryChanges?: MemoryChange[],
    shortfall?: MemoryShortfall,
  ): Promise<boolean> =>
    memory.checkMemoryAndConfirm(
      this,
      model,
      isMultimodalInit,
      projectionModel,
      draftModel,
      memoryChanges,
      shortfall,
    );
  checkStorageAndConfirm = (): Promise<boolean> =>
    memory.checkStorageAndConfirm();
  plannedEstimateSettings = (changes: MemoryChange[]): MemoryEstimateSettings =>
    memory.plannedEstimateSettings(this, changes);
  planMemoryForLoad = (
    model: Model,
    projectionModel?: Model,
    draftConfig?: DraftConfig,
    reclaimableBytes?: number,
  ): Promise<PlannedLoad | undefined> =>
    memory.planMemoryForLoad(
      this,
      model,
      projectionModel,
      draftConfig,
      reclaimableBytes,
    );
  releasableLoadedBytes = (): number => memory.releasableLoadedBytes(this);
  freeMemoryShortfall = (
    plan: PlannedLoad | undefined,
    fileBytes: number,
    reclaimableBytes: number,
  ): MemoryShortfall | undefined =>
    memory.freeMemoryShortfall(this, plan, fileBytes, reclaimableBytes);
  unverifiedMemory = (): Extract<MemoryVerdict, {kind: 'reject'}> =>
    memory.unverifiedMemory();
  showMemoryReject = (verdict: Extract<MemoryVerdict, {kind: 'reject'}>) =>
    memory.showMemoryReject(this, verdict);
  enterBenchmarkMode = (): Promise<void> => load.enterBenchmarkMode(this);
  exitBenchmarkMode = (): void => load.exitBenchmarkMode(this);
  initContext = (model: Model, mmProjPath?: string) =>
    load.initContext(this, model, mmProjPath);
  logDraftOnlyRefusal = (model: Model) => load.logDraftOnlyRefusal(this, model);
  recordModelLoadFailure = (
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
  ) => load.recordModelLoadFailure(this, model, error, options);
  proceedWithInitialization(
    model: Model,
    mmProjPath?: string,
    isMultimodalInit?: boolean,
    projectionModel?: Model,
    draftConfig?: DraftConfig,
    memoryChanges?: MemoryChange[],
  ): Promise<LlamaContext> {
    return load.proceedWithInitialization(
      this,
      model,
      mmProjPath,
      isMultimodalInit,
      projectionModel,
      draftConfig,
      memoryChanges,
    );
  }

  checkLastLoadCrash = (): Promise<CrashRecovery | null> =>
    load.checkLastLoadCrash();
  _releaseContextInternal = (clearActiveModel?: boolean) =>
    load._releaseContextInternal(this, clearActiveModel);
  releaseNativeContext = (context: LlamaContext) =>
    load.releaseNativeContext(this, context);
  releaseEngine = (clearActiveModel: boolean) =>
    load.releaseEngine(this, clearActiveModel);
  releaseContext = (clearActiveModel?: boolean) =>
    load.releaseContext(this, clearActiveModel);
  manualReleaseContext = () => load.manualReleaseContext(this);

  get activeModel(): Model | undefined {
    // Look in local models first, then remote models
    return (
      this.models.find(model => model.id === this.activeModelId) ||
      this.remoteModels.find(model => model.id === this.activeModelId)
    );
  }

  private get capabilityEnv(): CapabilityEnv {
    return {
      remoteCaps: serverStore.remoteCaps,
      listCaps: serverStore.listCaps,
      binding: this.activeRemoteBinding,
      isMultimodalActive: this.isMultimodalActive,
      activeContextSettings: this.activeContextSettings,
      activeModelId: this.activeModelId,
    };
  }

  /**
   * Capabilities of any model, active or not — the model card's entry point.
   * Never annotate it explicitly as `action`: that untracks the observable
   * reads, so every card would freeze on its first value while the suite
   * stayed green.
   */
  capsFor = (model: Model | undefined): ModelCapabilityView =>
    resolveModelCaps(model, this.capabilityEnv);

  /** Capabilities of the live session — chat's entry point. */
  get activeModelCaps(): ModelCapabilityView {
    return this.capsFor(this.activeModel);
  }

  get activeSamplerDefaults(): Samplers | undefined {
    return samplerDefaultsFor(
      this.activeModel,
      serverStore.remoteCaps,
      this.activeRemoteBinding,
    );
  }

  get lastUsedModel(): Model | undefined {
    return this.lastUsedModelId
      ? this.models.find(m => m.id === this.lastUsedModelId && m.isDownloaded)
      : undefined;
  }

  get memoryEstimateSettings(): MemoryEstimateSettings {
    return {
      ...this.contextInitParams,
      state_cache_budget_mb: stateCacheBudgetMb(this.deviceTier),
    };
  }

  /**
   * Returns a string context identifier for the active model.
   * For local models: the numeric native context ID as a string.
   * For remote models: "remote-{serverId}" string.
   */
  get contextId(): string | undefined {
    if (this.context) {
      return String(this.context.id);
    }
    const model = this.activeModel;
    if (model?.origin === ModelOrigin.REMOTE && model.serverId) {
      return `remote-${model.serverId}`;
    }
    return undefined;
  }

  /**
   * Derived from `serverStore.userSelectedModels` and `serverStore.servers` —
   * not from `serverModels`, so the list a server currently advertises does not
   * change which cards exist. Remote models are never stored in the persisted
   * `models` array.
   */
  get remoteModels(): Model[] {
    const models: Model[] = [];
    for (const selected of serverStore.userSelectedModels) {
      const server = serverStore.servers.find(s => s.id === selected.serverId);
      if (!server) {
        continue;
      }
      // Use the remote model ID as the display name
      models.push(
        createRemoteModel({
          serverId: selected.serverId,
          serverName: server.name,
          remoteModelId: selected.remoteModelId,
          modelName: selected.remoteModelId,
        }),
      );
    }
    return models;
  }

  setActiveModel(modelId: string) {
    this.activeModelId = modelId;
  }

  setRemoteModel = (model: Model): Promise<void> =>
    load.setRemoteModel(this, model);
  resolveRemoteServer = (
    serverId: string,
  ): Promise<{apiKey: string | undefined; server: ServerConfig}> =>
    load.resolveRemoteServer(this, serverId);
  selectModel = (model: Model): Promise<void> => load.selectModel(this, model);
  downloadHFModel = (
    hfModel: HuggingFaceModel,
    modelFile: ModelFile,
    options?: {
      enableVision?: boolean;
      projectionModelId?: string;
      allowAddon?: boolean;
    },
  ) => download.downloadHFModel(this, hfModel, modelFile, options);
  addHFModel = (
    hfModel: HuggingFaceModel,
    modelFile: ModelFile,
    options?: {enableVision?: boolean},
  ) => catalog.addHFModel(this, hfModel, modelFile, options);
  takeOverFile = (record: Model, picked: Model) =>
    catalog.takeOverFile(this, record, picked);
  registerOnboardingPalModel = (
    entry: OnboardingPalModelEntry,
  ): Promise<Model | undefined> =>
    catalog.registerOnboardingPalModel(this, entry);
  removeModelByFullPath = (fullPath: string) =>
    catalog.removeModelByFullPath(this, fullPath);
  addLocalModel = (localFilePath: string, hash?: string) =>
    catalog.addLocalModel(this, localFilePath, hash);
  updateModelChatTemplate = (modelId: string, newConfig: ChatTemplateConfig) =>
    catalog.updateModelChatTemplate(this, modelId, newConfig);
  updateModelStopWords = (
    modelId: string,
    newStopWords: CompletionParams['stop'],
  ) => catalog.updateModelStopWords(this, modelId, newStopWords);
  updateModelName = (modelId: string, newName: string) =>
    catalog.updateModelName(this, modelId, newName);
  resetModels = () => catalog.resetModels(this);
  resetModelChatTemplate = (modelId: string) =>
    catalog.resetModelChatTemplate(this, modelId);
  resetModelStopWords = (modelId: string) =>
    catalog.resetModelStopWords(this, modelId);
  resetModelName = (modelId: string) => catalog.resetModelName(this, modelId);

  async initializeGpuSettings() {
    const gpuCapabilities = await checkGpuSupport();

    // If GPU is not supported but currently enabled, disable it
    if (
      !gpuCapabilities.isSupported &&
      this.contextInitParams.no_gpu_devices === false
    ) {
      runInAction(() => {
        this.contextInitParams = {
          ...this.contextInitParams,
          no_gpu_devices: true,
          n_gpu_layers: 0,
        };
      });
    }
    // If GPU is supported, the persisted value will be used
  }

  setNoGpuDevices = (no_gpu_devices: boolean) => {
    runInAction(() => {
      this.contextInitParams = {
        ...this.contextInitParams,
        no_gpu_devices,
      };
    });
  };

  // New v2.0 setters
  setDevices = (devices: string[] | undefined) => {
    runInAction(() => {
      this.contextInitParams = {
        ...this.contextInitParams,
        devices,
      };
    });
  };

  setFlashAttnType = (flash_attn_type: 'auto' | 'on' | 'off') => {
    runInAction(() => {
      this.contextInitParams = {
        ...this.contextInitParams,
        flash_attn_type,
        // Reset cache types to F16 if flash attention is disabled
        ...(flash_attn_type !== 'off'
          ? {}
          : {
              cache_type_k: CacheType.F16,
              cache_type_v: CacheType.F16,
            }),
      };
    });
  };

  setKvUnified = (kv_unified: boolean) => {
    runInAction(() => {
      this.contextInitParams = {
        ...this.contextInitParams,
        kv_unified,
      };
    });
  };

  setNParallel = (n_parallel: number) => {
    runInAction(() => {
      this.contextInitParams = {
        ...this.contextInitParams,
        n_parallel,
      };
    });
  };

  updateUseAutoRelease = (useAutoRelease: boolean) => {
    runInAction(() => {
      this.useAutoRelease = useAutoRelease;
    });
  };

  updateModelStopTokens(ctx: LlamaContext, model: Model) {
    return catalog.updateModelStopTokens(this, ctx, model);
  }

  updateModelThinkingCapabilities(ctx: LlamaContext, model: Model) {
    return catalog.updateModelThinkingCapabilities(this, ctx, model);
  }

  /**
   * Learn-from-stream entry point. The first time a model actually emits
   * reasoning, flip axis-1 to learned 'yes'. Routes remote ids to ServerStore
   * (one direction). Idempotent and monotonic; never overrides a user
   * declaration (handled by the per-store writers).
   */
  recordReasoningObserved = (modelId: string): void => {
    const localModel = this.models.find(m => m.id === modelId);
    if (!localModel) {
      // Not a persisted local model → remote; delegate to ServerStore.
      serverStore.recordRemoteReasoningObserved(modelId);
      return;
    }
    const existing = localModel.reasoning;
    if (existing?.source === 'user' || existing?.isReasoning === 'yes') {
      return;
    }
    runInAction(() => {
      localModel.reasoning = {
        isReasoning: 'yes',
        source: 'learned',
        supportsEffort: existing?.supportsEffort ?? false,
        effortValues: existing?.effortValues ?? [],
        effortSource: existing?.effortSource ?? 'none',
      };
      localModel.supportsThinking = true;
    });
  };

  /**
   * Manual model-card override. Top of precedence; routes remote ids to
   * ServerStore, local to the persisted Model.
   */
  setReasoningOverride = (modelId: string, cap: ReasoningCapability): void => {
    const localModel = this.models.find(m => m.id === modelId);
    if (!localModel) {
      serverStore.setRemoteReasoningOverride(modelId, cap);
      return;
    }
    runInAction(() => {
      localModel.reasoning = cap;
      localModel.supportsThinking = cap.isReasoning === 'yes';
    });
  };

  /**
   * Models a chat can load: downloaded local models that are neither projection
   * models nor draft-only, plus remote models from configured servers. For
   * everything on disk, drafts included, read `displayModels`.
   */
  get availableModels(): Model[] {
    const localAvailable = filterProjectionModels(
      this.models.filter(
        model =>
          (model.isLocal ||
            model.origin === ModelOrigin.LOCAL ||
            model.isDownloaded) &&
          !isDraftOnlyModel(model) &&
          isStandaloneChatModel(model),
      ),
    );
    return [...localAvailable, ...this.remoteModels];
  }

  setInferencing(value: boolean) {
    this.inferencing = value;
  }

  setIsStreaming(value: boolean) {
    this.isStreaming = value;
  }

  /**
   * Waits for every earlier generation to end and for any context operation
   * queued by then (a model switch) to finish, then grants a lease on the
   * current engine; null when no model is ready.
   */
  acquireGeneration = (): Promise<GenerationLease | null> =>
    this.generationSlot.acquire(this.contextSettled, this.grantableEngine);

  /**
   * Resolves once the context operations queued by now are done and, while
   * there is no engine, every model load still running (an owed reload on
   * return, a load in its memory check) has settled too.
   */
  private contextSettled = async (): Promise<void> => {
    await this.contextOperationMutex;
    while (!this.engine && this.loadsInFlight.size > 0) {
      await Promise.all(this.loadsInFlight);
      await this.contextOperationMutex;
    }
  };

  tryAcquireGeneration = (): GenerationLease | null =>
    this.generationSlot.tryAcquire(this.grantableEngine);

  abortActiveGeneration = (): void => {
    vtrace('abortActive', {by: 'abortActiveGeneration'});
    this.generationSlot.abortActive();
  };

  /**
   * True while a chat, the local API server or any other caller holds the
   * engine or waits for it. Unlike `inferencing`, which only the chat screens
   * set. Observable.
   */
  get isGenerationBusy(): boolean {
    return this.generationSlot.isBusy;
  }

  private grantableEngine = (): CompletionEngine | null =>
    this.isReleasingContext ? null : (this.engine ?? null);
  getCompatibleProjectionModels = (modelId: string): Model[] =>
    projection.getCompatibleProjectionModels(this, modelId);
  setDefaultProjectionModel = (modelId: string, projectionModelId: string) =>
    projection.setDefaultProjectionModel(this, modelId, projectionModelId);
  getDefaultProjectionModel = (modelId: string): Model | undefined =>
    projection.getDefaultProjectionModel(this, modelId);
  getLLMsUsingProjectionModel = (projectionModelId: string): Model[] =>
    projection.getLLMsUsingProjectionModel(this, projectionModelId);
  getDownloadedLLMsUsingProjectionModel = (
    projectionModelId: string,
  ): Model[] =>
    projection.getDownloadedLLMsUsingProjectionModel(this, projectionModelId);
  hasRequiredProjectionModel = (model: Model): boolean =>
    projection.hasRequiredProjectionModel(this, model);
  getProjectionModelStatus = (
    model: Model,
  ): {
    isAvailable: boolean;
    state: 'not_needed' | 'downloaded' | 'downloading' | 'missing';
    projectionModel?: Model;
  } => projection.getProjectionModelStatus(this, model);
  canDeleteProjectionModel = (
    projectionModelId: string,
  ): {canDelete: boolean; reason?: string; dependentModels?: Model[]} =>
    projection.canDeleteProjectionModel(this, projectionModelId);
  cleanupOrphanedProjectionModel = (projectionModelId: string) =>
    projection.cleanupOrphanedProjectionModel(this, projectionModelId);
  cleanupOrphanedProjectionModels = (projectionModelIds: string[]) =>
    projection.cleanupOrphanedProjectionModels(this, projectionModelIds);
  setModelVisionEnabled = (modelId: string, enabled: boolean) =>
    projection.setModelVisionEnabled(this, modelId, enabled);
  getModelVisionPreference = (model: Model): boolean =>
    projection.getModelVisionPreference(this, model);
  startImageCompletion = (params: {
    prompt: string;
    image_path?: string;
    image_paths?: string[];
    systemMessage?: string;
    onToken?: (token: string) => void;
    onComplete?: (text: string) => void;
    onError?: (error: Error) => void;
  }): Promise<void> => load.startImageCompletion(this, params);
  fetchAndUpdateModelFileDetails(model: Model): Promise<void> {
    return catalog.fetchAndUpdateModelFileDetails(this, model);
  }

  updateModelHash = (modelId: string, force?: boolean) =>
    catalog.updateModelHash(this, modelId, force);

  isModelAvailable = (modelId?: string): boolean => {
    if (!modelId) {
      return false;
    }
    return this.availableModels.some(m => m.id === modelId);
  };

  // /**
  //  * Gets localized strings based on the current language from uiStore
  //  */
  // getL10n() {
  //   const language = uiStore.language;
  //   // Import the l10n object from locales
  //   const {l10n} = require('../locales');
  //   // Return the localized strings for the current language
  //   return l10n[language];
  // }

  clearDownloadError = () => {
    this.downloadError = null;
  };

  clearModelLoadError = () => {
    this.modelLoadError = null;
  };

  retryDownload = () => download.retryDownload(this);
}

export const modelStore = new ModelStore();
