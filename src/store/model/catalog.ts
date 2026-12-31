// The model list: presets, added and imported models, and what is known of each file.
// ModelStore holds the state and calls these functions with itself.

import {Platform} from 'react-native';
import DeviceInfo from 'react-native-device-info';
import {v4 as uuidv4} from 'uuid';
import * as RNFS from '@dr.pogodin/react-native-fs';
import {runInAction} from 'mobx';
import {LlamaContext} from 'llama.rn';
import {CompletionParams} from '../../utils/completionTypes';
import {fetchModelFilesDetails} from '../../api/hf';
import {
  deepMerge,
  getSHA256Hash,
  hfAsModel,
  getMmprojFiles,
  inferRepoFromModelId,
  parseSizeLabel,
} from '../../utils';
import {getRecommendedProjectionModel} from '../../utils/multimodalHelpers';
import {isCatalogPair} from '../../utils/recommendedModels';
import {excludeModelsFromBackup} from '../../utils/backupExclusion';
import {isDraftOnlyModel, isDraftVerdictPending} from '../../utils/mtp';
import {
  classifyGGUFMetadata,
  extractGGUFMetadataHintsFromInfo,
  inspectLocalGGUFFile,
} from '../../utils/ggufClassification';
import {getOriginalModelName} from '../../utils/formatters';
import type {OnboardingPalModelEntry} from '../onboarding/onboardingPals';
import {downloadManager} from '../../services/downloads';
import {classify, ClassifyPlatform} from '../../services/deviceRules/classify';
import {deriveUrl, parseDeviceRules} from '../../services/deviceRules/parse';
import {fetchRules} from '../../services/deviceRules/rules';
import {readDeviceSignals} from '../../services/deviceRules/signals';
import {readTotalMemoryLine} from '../../services/memory/budget';
import {
  DeviceRules,
  DeviceSignals,
  RuleCandidate,
  RuleDraft,
} from '../../services/deviceRules/types';
import androidRulesRaw from '../bundledDeviceRules/rules.android.json';
import iosRulesRaw from '../bundledDeviceRules/rules.ios.json';
import {
  getHFDefaultSettings,
  getLocalModelDefaultSettings,
  stops,
} from '../../utils/chat';
import {
  ChatTemplateConfig,
  HuggingFaceModel,
  Model,
  ModelFile,
  ModelOrigin,
  ModelType,
} from '../../utils/types';
import {detectThinkingCapability} from '../../utils/thinkingCapabilityDetection';
import NativeHardwareInfo from '../../specs/NativeHardwareInfo';
import {
  needsGGUFMetadata,
  parseGGUFMetadata,
  tiedEmbeddingBytes,
} from '../../utils/memoryEstimator';
import {
  readLocalGGUFEmbeddingTensors,
  readLocalGGUFTensorNames,
} from '../../utils/ggufHeader';
import {loadLlamaModelInfo} from 'llama.rn';

import {MODEL_LIST_VERSION, type ModelStore} from '../ModelStore';

const readTiedEmbeddingBytes = async (
  filePath: string,
  modelInfo: Record<string, unknown>,
  modelSize: number,
): Promise<number | undefined> => {
  try {
    const bytes = tiedEmbeddingBytes(
      await readLocalGGUFEmbeddingTensors(filePath, {
        version: Number(modelInfo.version),
        alignment: Number(modelInfo.alignment),
        dataOffset: Number(modelInfo.data_offset),
      }),
      modelSize,
    );
    if (bytes === undefined) {
      throw new Error('unrecognised token_embd tensor');
    }
    return bytes;
  } catch (error) {
    console.warn(
      '[ModelStore] GGUF tensor scan failed; the estimate counts its bound:',
      error,
    );
    return undefined;
  }
};

// Drafts downloaded before draft detection existed were classified as
// vision models (their repo carries an mmproj); re-derive so they heal.
// The pairing may have auto-downloaded that mmproj, and projection models
// are only reachable through a multimodal model's UI — which the heal
// removes — so the cleared ids are recorded (persisted with the same write
// that strips the pairing) and drained after download state is synced.
export function healDraftVisionClassification(store: ModelStore) {
  runInAction(() => {
    store.models.forEach(model => {
      // While the header cannot answer, a downloaded record is only
      // draft-classified by its filename; wait for the header backfill so
      // it can veto first.
      if (model.isDownloaded && isDraftVerdictPending(model)) {
        return;
      }
      if (model.supportsMultimodal && isDraftOnlyModel(model)) {
        const cleared = new Set(store.pendingProjectionCleanupIds);
        model.compatibleProjectionModels?.forEach(id => cleared.add(id));
        if (model.defaultProjectionModel) {
          cleared.add(model.defaultProjectionModel);
        }
        store.pendingProjectionCleanupIds = [...cleared];
        model.supportsMultimodal = false;
        model.capabilities = model.capabilities?.filter(c => c !== 'vision');
        model.compatibleProjectionModels = undefined;
        model.defaultProjectionModel = undefined;
        model.visionEnabled = undefined;
      }
    });
  });
}

// A text-only record sharing its id with a search file from a repo that
// ships an mmproj (a rule preset). Waits for the header backfill like the
// draft heal, so a metadata draft is never marked vision.
export function isUpgradeableToVision(
  store: ModelStore,
  model: Model,
): boolean {
  return (
    !model.supportsMultimodal &&
    model.modelType === undefined &&
    !isDraftOnlyModel(model) &&
    !(model.isDownloaded && isDraftVerdictPending(model))
  );
}

export function markAsVision(
  store: ModelStore,
  model: Model,
  searchFields?: Pick<
    Model,
    | 'compatibleProjectionModels'
    | 'defaultProjectionModel'
    | 'hfModel'
    | 'hfModelFile'
  >,
  enableVision?: boolean,
) {
  runInAction(() => {
    Object.assign(model, searchFields);
    model.supportsMultimodal = true;
    model.modelType = ModelType.VISION;
    model.capabilities = [
      ...new Set([...(model.capabilities ?? []), 'vision' as const]),
    ];
    model.visionEnabled = model.visionEnabled ?? enableVision ?? true;
  });
}

// Older builds wrote the projector pick onto a shadowed record without
// marking it vision. The projector is not fetched here; the model card
// offers it.
export function healShadowedVisionClassification(store: ModelStore) {
  runInAction(() => {
    store.models
      .filter(
        model =>
          model.defaultProjectionModel && store.isUpgradeableToVision(model),
      )
      .forEach(model => {
        const projector = store.models.find(
          m => m.id === model.defaultProjectionModel,
        );
        if (projector?.modelType === ModelType.PROJECTION) {
          store.markAsVision(model);
        }
      });
  });
}

export async function initializeStore(store: ModelStore) {
  const storedVersion = store.version || 0;
  console.log('models: ', store.models);

  // Resolve the crash marker before a startup load can retry that model.
  const recovered = await store.checkLastLoadCrash();
  runInAction(() => {
    store.lastLoadCrash = Boolean(recovered);
  });

  store.healDraftVisionClassification();
  store.healShadowedVisionClassification();

  // Sync download manager with active downloads
  await downloadManager.syncWithActiveDownloads(store.models);

  // After the sync so an in-flight mmproj download is visible and waits. A
  // failure retries next launch; it must not abort the rest of init.
  try {
    await store.drainPendingProjectionCleanup();
  } catch (error) {
    console.warn('[ModelStore] projection cleanup drain failed:', error);
  }

  await excludeModelsFromBackup();
  await store.relocateLegacyPresetFiles();

  // Apply the bundled offline floor immediately (no network) so the list is
  // never empty while a slow rules fetch is in flight, then merge/reconcile.
  const presets = await store.resolvePresets();

  if (storedVersion < MODEL_LIST_VERSION) {
    await store.mergeModelLists(presets);
    // mergeModelLists awaits the download-status checks (which re-anchor stale
    // container paths), so pruning here — as the non-migration branch does —
    // is now safe: a recoverable local model has already been settled and will
    // not be dropped as missing.
    store.removeInvalidLocalModels();
    // Only finalize the one-time migration once presets actually resolved.
    // An empty result signals a transient resolve failure (e.g. the RAM read
    // rejected); leave the version unbumped so the migration retries next
    // launch instead of locking in an empty default list.
    if (presets.length > 0) {
      runInAction(() => {
        store.version = MODEL_LIST_VERSION;
      });
    }
  } else {
    store.reconcilePresets(presets);
    await store.initializeDownloadStatus();
    store.removeInvalidLocalModels();
  }

  // Upgrade past the bundled floor to the online rules override in the
  // background; reconcile (id-keyed, dedup) folds in any newer set.
  store.upgradeToFetchedRules();

  await store.initializeGpuSettings(); // Should be awaited to ensure GPU settings are applied before initializing context

  // Initialize available memory ceiling at app startup if not set
  if (store.availableMemoryCeiling === undefined) {
    try {
      const availableBytes = await NativeHardwareInfo.getAvailableMemory();
      runInAction(() => {
        store.availableMemoryCeiling = availableBytes;
      });
    } catch (error) {
      // Fallback when native call fails
      console.warn(
        '[ModelStore] Native getAvailableMemory failed, using fallback:',
        error,
      );
      // min(60% of RAM, RAM - 1.2 GB); left unset if the total is unread.
      const line = await readTotalMemoryLine();
      if (line !== undefined) {
        runInAction(() => {
          store.availableMemoryCeiling = line;
        });
      }
    }
  }

  if (Platform.OS === 'android') {
    await store.raiseCeilingToTotalMemoryLine();
  }

  // Load missing GGUF metadata for downloaded models (background, non-blocking)
  store.loadMissingGGUFMetadata();

  // Resolve the verified destination before an automatic load can lock
  // the private source or race a migration.
  await store.startModelFolder();

  // Check if we need to reload an auto-released model (for app restarts)
  store.restoreAutoReleasedModel().catch(error => {
    console.warn('[ModelStore] auto-released model restore failed:', error);
  });
}

// Synthesize the minimal {hfModel, modelFile} pair the unchanged hfAsModel
// reads from a thin candidate, with no network. The deterministic downloadUrl
// is set here; HF-derivable data (oid/lfs/templates) resolves at download. A
// multimodal candidate's explicit mmproj is synthesized into a sibling so
// vision detection pairs the projector and its size enters the fit check.
export function candidateToPair(
  store: ModelStore,
  candidate: RuleCandidate,
): {hfModel: HuggingFaceModel; modelFile: ModelFile} {
  const modelFile: ModelFile = {
    rfilename: candidate.hfFilename,
    url: deriveUrl(candidate.hfRepo, candidate.hfFilename),
    size: candidate.sizeBytes,
  };
  const siblings: ModelFile[] | undefined = candidate.mmproj
    ? [
        {rfilename: candidate.hfFilename, size: candidate.sizeBytes},
        {
          rfilename: candidate.mmproj.hfFilename,
          url: deriveUrl(candidate.mmproj.hfRepo, candidate.mmproj.hfFilename),
          size: candidate.mmproj.sizeBytes,
        },
      ]
    : undefined;
  const hfModel = {
    id: candidate.hfRepo,
    author: candidate.hfRepo.split('/')[0],
    url: `https://huggingface.co/${candidate.hfRepo}`,
    gguf: {total: candidate.params ?? 0},
    siblings,
  } as unknown as HuggingFaceModel;
  return {hfModel, modelFile};
}

// A draft usually lives in a repo other than its target's, so unlike mmproj it
// cannot be an hfAsModel sibling and needs its own {hfModel, modelFile} pair.
export function draftToStub(store: ModelStore, draft: RuleDraft): Model {
  const modelFile: ModelFile = {
    rfilename: draft.hfFilename,
    url: deriveUrl(draft.hfRepo, draft.hfFilename),
    size: draft.sizeBytes,
  };
  const hfModel = {
    id: draft.hfRepo,
    author: draft.hfRepo.split('/')[0],
    url: `https://huggingface.co/${draft.hfRepo}`,
    gguf: {total: 0},
    siblings: undefined,
  } as unknown as HuggingFaceModel;
  return {...hfAsModel(hfModel, modelFile), modelType: ModelType.DRAFT};
}

// Materialize the device-tier preset list from rules. Each thin candidate is
// turned into the minimal pair hfAsModel reads (candidateToPair), so the
// result is origin:HF, identical to an HF-browser add. Multimodal candidates
// also push their mmproj projector stub (mirrors addHFModel) so the projection
// is resolvable for download. Deduped by model.id (author/repo/filename),
// first wins.
export function resolvePresetModels(
  store: ModelStore,
  rules: DeviceRules,
  signals: DeviceSignals,
): Model[] {
  const tier = classify(
    signals,
    rules.classifier,
    Platform.OS as ClassifyPlatform,
  );
  const flat = rules.tiers[tier].models.flatMap(candidate => {
    const {hfModel, modelFile} = store.candidateToPair(candidate);
    const llm = hfAsModel(hfModel, modelFile);
    let named = candidate.displayName
      ? {...llm, name: candidate.displayName}
      : llm;

    const extras: Model[] = [];
    if (named.supportsMultimodal) {
      const projModels = getMmprojFiles(hfModel.siblings || []).map(file =>
        hfAsModel(hfModel, file),
      );
      extras.push(...projModels);
    }
    if (candidate.draft) {
      const draftStub = store.draftToStub(candidate.draft);
      named = {...named, defaultDraftModel: draftStub.id};
      extras.push(draftStub);
    }
    return [named, ...extras];
  });

  // Dedup on the full model id (author/repo/filename) so two authors sharing a
  // repo name + filename don't collapse. The id also spans origins, matching a
  // legacy origin:PRESET download against a new origin:HF rule entry.
  const seen = new Set<string>();
  const presets: Model[] = [];
  for (const model of flat) {
    if (seen.has(model.id)) {
      continue;
    }
    seen.add(model.id);
    presets.push({...model, isRulePreset: true});
  }
  return presets;
}

// Resolve the preset list from the bundled offline floor only — no network. This
// populates the model list immediately on first launch so a slow or hanging
// rules fetch can never leave the list empty. The fetched online override is
// applied afterwards by upgradeToFetchedRules (fire-and-forget).
export async function resolvePresets(store: ModelStore): Promise<Model[]> {
  try {
    const signals = await readDeviceSignals();
    const bundledRaw = Platform.OS === 'ios' ? iosRulesRaw : androidRulesRaw;
    const rules = parseDeviceRules(bundledRaw, DeviceInfo.getVersion());
    const tier = classify(
      signals,
      rules.classifier,
      Platform.OS as ClassifyPlatform,
    );
    runInAction(() => {
      store.deviceTier = tier;
      store.rulesVersion = rules.rulesVersion;
    });
    return store.resolvePresetModels(rules, signals);
  } catch (error) {
    console.warn('[ModelStore] preset resolution failed:', error);
    return [];
  }
}

// Fetch the online rules override and, if it parses to a usable rule set,
// re-classify and reconcile so the list upgrades past the bundled floor. Runs
// off the first-population path (fire-and-forget); any failure leaves the
// already-applied bundled presets in place.
export async function upgradeToFetchedRules(store: ModelStore): Promise<void> {
  try {
    const fetched = await fetchRules(DeviceInfo.getVersion());
    if (!fetched) {
      return;
    }
    const signals = await readDeviceSignals();
    const tier = classify(
      signals,
      fetched.classifier,
      Platform.OS as ClassifyPlatform,
    );
    runInAction(() => {
      store.deviceTier = tier;
      store.rulesVersion = fetched.rulesVersion;
    });
    store.reconcilePresets(store.resolvePresetModels(fetched, signals));
  } catch (error) {
    console.warn('[ModelStore] fetched-rules upgrade failed:', error);
  }
}

// Reconcile the freshly-resolved rule presets into the model list. Keyed on the
// full model id (author/repo/filename), which spans origins: a downloaded
// legacy PRESET and a new origin:HF rule entry share it, so the kept download
// suppresses the rule stub (no duplicate card, no re-download).
//
// Two-sided so the list stays equal to the current rule set:
//  - prune non-downloaded rule-provenance stubs no longer in the fresh set
//    (a newer rulesVersion dropped them, or the device re-tiered). Downloaded
//    models of any origin and user-added HF/LOCAL models are never pruned,
//    nor is a projector or draft that a kept model still names: without its
//    record the companion could not be downloaded any more.
//  - append the fresh presets not already represented by a kept model.
export function reconcilePresets(store: ModelStore, presets: Model[]) {
  if (presets.length === 0) {
    return;
  }
  const freshIds = new Set(presets.map(p => p.id));
  const isCurrent = (m: Model) =>
    !m.isRulePreset || m.isDownloaded || freshIds.has(m.id);
  const companionIds = new Set(
    store.models
      .filter(isCurrent)
      .flatMap(m => [
        m.defaultProjectionModel,
        ...(m.compatibleProjectionModels ?? []),
        m.defaultDraftModel,
      ]),
  );
  const kept = store.models.filter(m => isCurrent(m) || companionIds.has(m.id));
  const existing = new Set(kept.map(m => m.id));
  const toAdd = presets.filter(p => !existing.has(p.id));
  if (kept.length === store.models.length && toAdd.length === 0) {
    return;
  }
  runInAction(() => {
    store.models = [...kept, ...toAdd];
  });
}

export function mergeModelLists(store: ModelStore, presets: Model[] = []) {
  // The default list is data-driven: rule-resolved origin:HF presets replace
  // the old static PRESET array. Keep every downloaded model regardless of
  // origin, drop non-downloaded PRESET stubs, then reconcile the resolved
  // presets in by model.id (author/repo/filename, origin-spanning) so a kept
  // legacy PRESET download suppresses its rule stub.
  const mergedModels = [...store.models].filter(
    model => model.origin !== ModelOrigin.PRESET || model.isDownloaded,
  );

  // Handle HF and LOCAL models
  mergedModels.forEach(model => {
    if (
      model.origin === ModelOrigin.HF ||
      model.origin === ModelOrigin.LOCAL ||
      model.isLocal
    ) {
      // Reset default settings
      if (model.origin === ModelOrigin.LOCAL || model.isLocal) {
        const defaultSettings = getLocalModelDefaultSettings();
        model.defaultChatTemplate = {...defaultSettings.chatTemplate};
        model.defaultStopWords = defaultSettings.completionParams.stop;
      } else if (model.origin === ModelOrigin.HF) {
        const defaultSettings = getHFDefaultSettings(
          model.hfModel as HuggingFaceModel,
        );
        model.defaultChatTemplate = {...defaultSettings.chatTemplate};
        model.defaultStopWords = defaultSettings.completionParams.stop;
      }

      // Update current settings while preserving any customizations
      model.chatTemplate = deepMerge(
        model.chatTemplate || {},
        model.defaultChatTemplate,
      );
      model.stopWords = [
        ...(model.stopWords || []),
        ...(model.defaultStopWords || []),
      ];

      // Infer repo from model.id if missing (for existing HF models)
      if (model.origin === ModelOrigin.HF && !model.repo) {
        const inferredRepo = inferRepoFromModelId(model.id);
        if (inferredRepo) {
          model.repo = inferredRepo;
          console.log(
            `[ModelStore] Inferred repo "${inferredRepo}" from model.id: ${model.id}`,
          );
        }
      }
    }
  });

  runInAction(() => {
    store.models = mergedModels;
  });

  store.reconcilePresets(presets);

  // Returned (not awaited) so callers inside runInAction can stay sync while
  // initializeStore can still await settlement before pruning local models.
  return store.initializeDownloadStatus();
}

/**
 * Removes a model from the models list if it is not downloaded.
 * @param modelId - The ID of the model to remove.
 * @returns boolean - Returns true if the model was removed, false otherwise.
 */
export function removeModelFromList(store: ModelStore, model: Model): boolean {
  const modelIndex = store.models.findIndex(
    m => m.id === model.id && m.origin === model.origin,
  );
  if (modelIndex !== -1) {
    const _model = store.models[modelIndex];
    if (!_model.isDownloaded) {
      runInAction(() => {
        store.models.splice(modelIndex, 1);
      });
      return true;
    }
  }
  return false;
}

export async function prepareMetadataForCheck(
  store: ModelStore,
  model: Model,
): Promise<Model> {
  if (!needsGGUFMetadata(model)) {
    return model;
  }
  try {
    await store.fetchAndPersistGGUFMetadata(model);
  } catch {
    return model;
  }
  return store.models.find(m => m.id === model.id) ?? model;
}

/**
 * Fetch and persist GGUF metadata for a downloaded model
 * Called after download completes to enable accurate memory estimation
 */
export async function fetchAndPersistGGUFMetadata(
  store: ModelStore,
  model: Model,
) {
  try {
    const filePath = await store.getModelFullPath(model);
    if (!filePath) {
      console.warn(
        '[ModelStore] Cannot fetch GGUF metadata: model path is undefined',
      );
      return;
    }

    const modelInfo = await loadLlamaModelInfo(filePath);
    if (!modelInfo || typeof modelInfo !== 'object') {
      const localProbe = await inspectLocalGGUFFile(filePath, model.filename);
      if (localProbe && !localProbe.classification.isStandaloneChat) {
        runInAction(() => {
          model.ggufRole = localProbe.classification.role;
          if (localProbe.classification.role === 'projector') {
            model.modelType = ModelType.PROJECTION;
          } else if (localProbe.classification.role === 'draft') {
            model.modelType = ModelType.DRAFT;
          }
        });
      } else {
        console.warn('[ModelStore] Invalid model info returned');
      }
      return;
    }

    const infoRecord = modelInfo as Record<string, unknown>;
    const hints = extractGGUFMetadataHintsFromInfo(infoRecord);
    const metadata = parseGGUFMetadata(infoRecord);
    if (!metadata) {
      // Non-LLM GGUF (e.g. mmproj / clip, secondary split shard, imatrix, adapter):
      // classify directly from header KV hints so it is never offered as a chat model.
      const hintVerdict = classifyGGUFMetadata(hints, model.filename);
      if (hintVerdict) {
        runInAction(() => {
          model.ggufRole = hintVerdict.role;
          if (hintVerdict.role === 'projector') {
            model.modelType = ModelType.PROJECTION;
          } else if (hintVerdict.role === 'draft') {
            model.modelType = ModelType.DRAFT;
          }
        });
      }
      return;
    }
    const has_trunk = metadata.nextn_predict_layers
      ? await store.readHasTrunk(model, filePath, modelInfo)
      : undefined;
    const tied_embd_bytes =
      Platform.OS === 'android'
        ? await readTiedEmbeddingBytes(filePath, infoRecord, model.size)
        : undefined;

    const paramCount = parseSizeLabel((modelInfo as any)['general.size_label']);
    const mergedMeta = {...metadata, has_trunk, tied_embd_bytes};
    const roleVerdict = classifyGGUFMetadata(mergedMeta, model.filename);
    if (roleVerdict) {
      mergedMeta.ggufRole = roleVerdict.role;
    }

    runInAction(() => {
      model.ggufMetadata = mergedMeta;
      if (roleVerdict) {
        model.ggufRole = roleVerdict.role;
        if (roleVerdict.role === 'projector') {
          model.modelType = ModelType.PROJECTION;
        } else if (roleVerdict.role === 'draft') {
          model.modelType = ModelType.DRAFT;
        }
      }
      if (!model.params && paramCount) {
        model.params = paramCount;
      }
    });
  } catch (error) {
    console.warn('[ModelStore] Failed to fetch GGUF metadata:', error);
  }
}

export async function readHasTrunk(
  store: ModelStore,
  model: Model,
  filePath: string,
  modelInfo: object,
): Promise<boolean | undefined> {
  const {version, alignment, data_offset} = modelInfo as Record<string, number>;
  try {
    const names = await readLocalGGUFTensorNames(filePath, {
      version,
      alignment,
      dataOffset: data_offset,
    });
    const hasTrunk = names.some(name => name.startsWith('blk.0.'));
    console.log(
      `[ModelStore] tensor names read: ${model.id} tensors=${names.length} has_trunk=${hasTrunk}`,
    );
    return hasTrunk;
  } catch (error) {
    console.warn(`[ModelStore] tensor names unread: ${model.id}`, error);
    return undefined;
  }
}

/**
 * Load GGUF metadata for downloaded models whose stored metadata is missing
 * or out of date, or whose header has not answered the draft check yet (MTP
 * layers with the trunk unread).
 * Runs in background, doesn't block startup.
 */
export function loadMissingGGUFMetadata(store: ModelStore) {
  const modelsNeedingMetadata = store.models.filter(
    m =>
      needsGGUFMetadata(m) ||
      (m.isDownloaded &&
        isDraftVerdictPending(m) &&
        m.modelType !== ModelType.PROJECTION),
  );

  if (modelsNeedingMetadata.length === 0) {
    return;
  }

  // Fetch in background, don't block startup
  (async () => {
    for (const model of modelsNeedingMetadata) {
      try {
        await store.fetchAndPersistGGUFMetadata(model);
      } catch (error) {
        // Log but continue - not critical for startup
        console.warn(
          '[ModelStore] Failed to fetch metadata for',
          model.name,
          error,
        );
      }
    }
  })();
}

/**
 * Adds a new HF model to the models list, only if it doesn't exist yet.
 * For multimodal models, ensures all required projection models are also added.
 * @param hfModel - The Hugging Face model to add.
 * @param modelFile - The model file to add.
 * @param options.enableVision - The caller's vision choice, applied when an
 * existing text-only record is upgraded to vision.
 * @returns The new model that was added.
 */
export async function addHFModel(
  store: ModelStore,
  hfModel: HuggingFaceModel,
  modelFile: ModelFile,
  options?: {enableVision?: boolean},
) {
  const newModel = hfAsModel(hfModel, modelFile);
  const storeModel = store.models.find(m => m.id === newModel.id);

  // A pinned download is exactly the file that was picked, so a record that
  // isn't downloaded yet takes over that file instead of its older one.
  if (
    storeModel &&
    (modelFile.pinned || storeModel.hfModelFile?.pinned) &&
    !storeModel.isDownloaded &&
    !downloadManager.isDownloading(storeModel.id)
  ) {
    store.takeOverFile(storeModel, newModel);
    if (isCatalogPair(hfModel, modelFile)) {
      // The checked projector comes with the checked chat file.
      runInAction(() => {
        storeModel.defaultProjectionModel = newModel.defaultProjectionModel;
      });
    }
  }

  // For non-multimodal models, return early if the model already exists
  if (storeModel && !newModel.supportsMultimodal) {
    return storeModel;
  }

  // Add the model to the store if it doesn't exist
  let modelToReturn = storeModel;
  if (!storeModel) {
    runInAction(() => {
      store.models.push(newModel);
    });
    // The store keeps its own observable copy: a change to `newModel` after
    // this, such as the projector the user chose, would be lost.
    modelToReturn = store.models.find(m => m.id === newModel.id);
  }

  // For multimodal models, always ensure projection models are in the store
  if (
    newModel.supportsMultimodal &&
    newModel.compatibleProjectionModels?.length
  ) {
    // Get the mmproj files from the repository
    const mmprojFiles = getMmprojFiles(hfModel.siblings || []);

    // Add each projection model to the store if it doesn't exist
    for (const mmprojFile of mmprojFiles) {
      const projModelId = `${hfModel.id}/${mmprojFile.rfilename}`;
      const existingProjModel = store.models.find(m => m.id === projModelId);

      if (!existingProjModel) {
        // Create and add the projection model
        const projModel = hfAsModel(hfModel, mmprojFile);
        runInAction(() => {
          store.models.push(projModel);
        });
      } else if (
        mmprojFile.pinned &&
        !existingProjModel.isDownloaded &&
        !downloadManager.isDownloading(projModelId)
      ) {
        store.takeOverFile(existingProjModel, hfAsModel(hfModel, mmprojFile));
      }
    }

    if (storeModel && store.isUpgradeableToVision(storeModel)) {
      store.markAsVision(
        storeModel,
        {
          compatibleProjectionModels: newModel.compatibleProjectionModels,
          defaultProjectionModel: newModel.defaultProjectionModel,
          hfModel: newModel.hfModel,
          hfModelFile: newModel.hfModelFile,
        },
        options?.enableVision,
      );
    } else if (storeModel?.supportsMultimodal) {
      // Refresh projection model references; keep the user's pick.
      const updatedCompatibleModels = mmprojFiles.map(
        file => `${hfModel.id}/${file.rfilename}`,
      );

      runInAction(() => {
        // Update compatible projection models list
        storeModel.compatibleProjectionModels = updatedCompatibleModels;

        // Ensure default projection model is set if not already set
        if (
          !storeModel.defaultProjectionModel &&
          updatedCompatibleModels.length > 0
        ) {
          // Use the same logic as hfAsModel to determine the default
          const mmprojFilenames = mmprojFiles.map(file => file.rfilename);
          const recommendedFile = getRecommendedProjectionModel(
            modelFile.rfilename,
            mmprojFilenames,
          );
          if (recommendedFile) {
            storeModel.defaultProjectionModel = `${hfModel.id}/${recommendedFile}`;
          }
        }
      });
    }
  }

  // If this is a projection model, check if we need to update any vision models
  if (newModel.modelType === ModelType.PROJECTION) {
    // Get the repository ID from the model ID
    const repoId = newModel.id.split('/').slice(0, 2).join('/');

    // Find vision models from the same repository
    const visionModels = store.models.filter(
      m =>
        m.supportsMultimodal && m.id.startsWith(repoId) && m.id !== newModel.id,
    );

    // Update the compatible projection models for each vision model
    for (const visionModel of visionModels) {
      if (!visionModel.compatibleProjectionModels?.includes(newModel.id)) {
        runInAction(() => {
          if (!visionModel.compatibleProjectionModels) {
            visionModel.compatibleProjectionModels = [];
          }
          visionModel.compatibleProjectionModels.push(newModel.id);

          // If no default projection model is set, set this one as default
          if (!visionModel.defaultProjectionModel) {
            visionModel.defaultProjectionModel = newModel.id;
          }
        });
      }
    }
  }

  await store.refreshDownloadStatuses();
  return modelToReturn;
}

/** The repository comes along: its file list tells a pair from a single file. */
export function takeOverFile(store: ModelStore, record: Model, picked: Model) {
  runInAction(() => {
    record.hfModel = picked.hfModel;
    record.hfModelFile = picked.hfModelFile;
    record.downloadUrl = picked.downloadUrl;
    record.size = picked.size;
  });
}

/**
 * Lazy-register a curated onboarding-pal HF entry into `models`.
 * Single writer for HF-origin onboarding picks; only call site is
 * `useOnboardingHandlers.finish`. Synthesizes the minimal
 * `{hfModel, modelFile}` pair and delegates to `addHFModel`, which
 * provides idempotency. `siblings: []` keeps `isVisionRepo` false so
 * no projection model materializes (text-only by design).
 */
export async function registerOnboardingPalModel(
  store: ModelStore,
  entry: OnboardingPalModelEntry,
): Promise<Model | undefined> {
  const modelFile: ModelFile = {
    rfilename: entry.filename,
    url: entry.downloadUrl,
    size: entry.sizeBytes,
  } as ModelFile;
  const hfModel: HuggingFaceModel = {
    id: entry.repo,
    author: entry.author,
    url: `https://huggingface.co/${entry.repo}`,
    gguf: {total: entry.params},
    siblings: [] as ModelFile[],
  } as HuggingFaceModel;
  return store.addHFModel(hfModel, modelFile);
}

export function removeModelByFullPath(store: ModelStore, fullPath: string) {
  const index = store.models.findIndex(
    m =>
      (m.isLocal || m.origin === ModelOrigin.LOCAL) && m.fullPath === fullPath,
  );
  if (index !== -1) {
    store.models.splice(index, 1);
  }
}

export async function addLocalModel(
  store: ModelStore,
  localFilePath: string,
  hash?: string,
) {
  const filename = localFilePath.split('/').pop(); // Extract filename from path
  if (!filename) {
    throw new Error('Invalid local file path');
  }

  // Read file size from disk
  let fileSize = 0;
  try {
    const stat = await RNFS.stat(localFilePath);
    fileSize = Number(stat.size) || 0;
  } catch (e) {
    console.warn('[ModelStore] Failed to read file size:', e);
  }

  const defaultSettings = getLocalModelDefaultSettings();

  const model: Model = {
    id: uuidv4(), // Generate a unique ID
    author: '',
    name: filename,
    size: fileSize,
    params: 0, // Will be updated after GGUF metadata read
    isDownloaded: true,
    downloadUrl: '',
    hfUrl: '',
    progress: 0,
    filename,
    fullPath: localFilePath,
    hash,
    isLocal: true, // Kept for backward compatibility
    origin: ModelOrigin.LOCAL,
    defaultChatTemplate: {...defaultSettings.chatTemplate},
    chatTemplate: {...defaultSettings.chatTemplate},
    defaultStopWords: [...(defaultSettings?.completionParams?.stop || [])],
    stopWords: [...(defaultSettings?.completionParams?.stop || [])],
    defaultCompletionSettings: defaultSettings.completionParams,
    completionSettings: {...defaultSettings.completionParams},
  };

  runInAction(() => {
    store.models.push(model);
    store.refreshDownloadStatuses();
  });

  // In the visible folder, a model added from a file gets its `<file>.json` too.
  await store.writeModelSidecar(model, localFilePath);

  // Get the MobX observable version — the plain `model` object was wrapped
  // in a proxy when pushed into the observable array. We must pass the proxy
  // so that mutations inside fetchAndPersistGGUFMetadata trigger reactivity.
  const observableModel = store.models.find(m => m.id === model.id);
  if (observableModel) {
    await store.fetchAndPersistGGUFMetadata(observableModel);
  }
}

export function updateModelChatTemplate(
  store: ModelStore,
  modelId: string,
  newConfig: ChatTemplateConfig,
) {
  const model = store.models.find(m => m.id === modelId);
  if (model) {
    runInAction(() => {
      model.chatTemplate = newConfig;
    });
  }
}

export function updateModelStopWords(
  store: ModelStore,
  modelId: string,
  newStopWords: CompletionParams['stop'],
) {
  const model = store.models.find(m => m.id === modelId);
  if (model) {
    runInAction(() => {
      model.stopWords = newStopWords;
    });
  }
}

export function updateModelName(
  store: ModelStore,
  modelId: string,
  newName: string,
) {
  const model = store.models.find(m => m.id === modelId);
  if (model) {
    runInAction(() => {
      model.name = newName;
    });
  }
}

export async function resetModels(store: ModelStore) {
  const localModels = store.models.filter(
    model => model.isLocal || model.origin === ModelOrigin.LOCAL,
  );
  localModels.forEach(model => {
    const defaultSettings = getLocalModelDefaultSettings();
    // We change the default settings as well, in case the app introduces new settings.
    model.defaultChatTemplate = {...defaultSettings.chatTemplate};
    model.defaultStopWords = [
      ...(defaultSettings?.completionParams?.stop || []),
    ];
    model.chatTemplate = {...defaultSettings.chatTemplate};
    model.stopWords = [...(defaultSettings?.completionParams?.stop || [])];

    // Clear GGUF metadata to force re-fetch with correct number types
    model.ggufMetadata = undefined;
  });

  const hfModels = store.models.filter(
    model => model.origin === ModelOrigin.HF,
  );
  hfModels.forEach(model => {
    const defaultSettings = getHFDefaultSettings(
      model.hfModel as HuggingFaceModel,
    );
    // We change the default settings as well, in case the app introduces new settings.
    model.defaultChatTemplate = {...defaultSettings.chatTemplate};
    model.defaultStopWords = [
      ...(defaultSettings?.completionParams?.stop || []),
    ];
    model.chatTemplate = {...defaultSettings.chatTemplate};
    model.stopWords = [...(defaultSettings?.completionParams?.stop || [])];

    // Clear GGUF metadata to force re-fetch with correct number types
    model.ggufMetadata = undefined;
  });

  // Re-resolve the device-appropriate presets so reset repopulates the
  // default rule list synchronously, mirroring initializeStore (rather than
  // leaving it empty until the next launch re-migrates).
  const presets = await store.resolvePresets();

  runInAction(() => {
    // Seed with the kept local/HF models so the preset reconcile dedups
    // against them (a downloaded HF model matching a rule preset is not
    // duplicated).
    store.models = [...localModels, ...hfModels];
    store.version = 0;
    store.mergeModelLists(presets);

    // mergeModelLists appends defaultStopWords onto existing stopWords to
    // preserve user customizations; on the just-reset kept models that
    // duplicates the seeded defaults. Dedup the affected models (distinct
    // entries are preserved).
    [...localModels, ...hfModels].forEach(model => {
      model.stopWords = [...new Set(model.stopWords)];
    });
  });

  // Re-fetch GGUF metadata with correct number types
  store.loadMissingGGUFMetadata();
}

export function resetModelChatTemplate(store: ModelStore, modelId: string) {
  const model = store.models.find(m => m.id === modelId);
  if (model) {
    runInAction(() => {
      model.chatTemplate = {...model.defaultChatTemplate};
    });
  }
}

export function resetModelStopWords(store: ModelStore, modelId: string) {
  const model = store.models.find(m => m.id === modelId);
  if (model) {
    runInAction(() => {
      model.stopWords = [...(model.defaultStopWords || [])];
    });
  }
}

export function resetModelName(store: ModelStore, modelId: string) {
  const model = store.models.find(m => m.id === modelId);
  if (model) {
    runInAction(() => {
      model.name = getOriginalModelName(model);
    });
  }
}

/**
 * Updates stop tokens for a model based on its context and chat template
 * @param ctx - The LlamaContext instance
 * @param model - App model to update stop tokens for
 */
export async function updateModelStopTokens(
  store: ModelStore,
  ctx: LlamaContext,
  model: Model,
) {
  const storeModel = store.models.find(m => m.id === model.id);
  if (!storeModel) {
    return;
  }

  const stopTokens: string[] = [];

  try {
    // Get EOS token from model metadata
    const eos_token_id = Number(
      (ctx.model as any)?.metadata?.['tokenizer.ggml.eos_token_id'],
    );

    if (!isNaN(eos_token_id)) {
      const detokenized = await ctx.detokenize([eos_token_id]);
      if (detokenized) {
        stopTokens.push(detokenized);
      }
    }

    // Add relevant stop tokens from chat templates
    // First check model's custom chat template.
    const template = storeModel.chatTemplate?.chatTemplate;
    console.log('template: ', template);
    if (template) {
      const templateStops = stops.filter(stop => template.includes(stop));
      stopTokens.push(...templateStops);
    }

    // Then check context's chat template
    const ctxtTemplate = (ctx.model as any)?.metadata?.[
      'tokenizer.chat_template'
    ];
    if (ctxtTemplate) {
      const contextStops = stops.filter(stop => ctxtTemplate.includes(stop));
      stopTokens.push(...contextStops);
    }

    console.log('stopTokens: ', stopTokens);
    // Only update if we found stop tokens
    if (stopTokens.length > 0) {
      runInAction(() => {
        // Helper function to check and update stop tokens
        const updateStopTokens = (words: CompletionParams['stop']) => {
          const uniqueStops = Array.from(
            new Set([...(words || []), ...stopTokens]),
          ).filter(Boolean); // Remove any null/undefined/empty values
          return uniqueStops;
        };

        // Update both default and current completion settings
        storeModel.defaultStopWords = updateStopTokens(
          storeModel.defaultStopWords,
        );
        storeModel.stopWords = updateStopTokens(storeModel.stopWords);
      });
    }
  } catch (error) {
    console.error('Error updating model stop tokens:', error);
    // Continue execution - stop token update is not critical
  }
}

/**
 * Update model thinking capabilities based on the loaded context
 */
export async function updateModelThinkingCapabilities(
  store: ModelStore,
  ctx: LlamaContext,
  model: Model,
) {
  try {
    const storeModel = store.models.find(m => m.id === model.id);
    if (!storeModel) {
      return;
    }

    // Detection is the 'detected' writer; it must not override a user
    // declaration or a learned flip (precedence: user > learned > detected).
    if (
      storeModel.reasoning?.source === 'user' ||
      storeModel.reasoning?.source === 'learned'
    ) {
      return;
    }

    const result = await detectThinkingCapability(ctx);

    runInAction(() => {
      // Keep the deprecated boolean + tags in sync for back-compat readers.
      storeModel.supportsThinking = result.supported;
      if (result.thinkingStartTag) {
        storeModel.thinkingStartTag = result.thinkingStartTag;
      }
      if (result.thinkingEndTag) {
        storeModel.thinkingEndTag = result.thinkingEndTag;
      }
      storeModel.reasoning = {
        isReasoning: result.supported ? 'yes' : 'no',
        source: 'detected',
        supportsEffort: false,
        effortValues: [],
        effortSource: 'none',
      };
    });
  } catch (error) {
    console.error('Error updating model thinking capabilities:', error);
    // Continue execution - thinking capability detection is not critical
  }
}

/**
 * Fetches and updates model file details from HuggingFace.
 * This is used when we need to get the lfs.oid for integrity checks.
 * @param model - The model to update
 * @returns Promise<void>
 */
export async function fetchAndUpdateModelFileDetails(
  store: ModelStore,
  model: Model,
): Promise<void> {
  if (!model.hfModel?.id) {
    return;
  }

  try {
    const fileDetails = await fetchModelFilesDetails(model.hfModel.id);
    const matchingFile = fileDetails.find(
      file => file.path === model.hfModelFile?.rfilename,
    );

    if (matchingFile && matchingFile.lfs) {
      runInAction(() => {
        if (model.hfModelFile) {
          model.hfModelFile.lfs = matchingFile.lfs;
        }
      });
    }
  } catch (error) {
    console.error('Failed to fetch model file details:', error);
  }
}

// Expensive operation.
// It will be calculating hash if hash is not set, unless force is true.
export async function updateModelHash(
  store: ModelStore,
  modelId: string,
  force: boolean = false,
) {
  const model = store.models.find(m => m.id === modelId);

  // We only update hash if the model is downloaded and not currently being downloaded.
  if (model?.isDownloaded && !downloadManager.isDownloading(modelId)) {
    // If not forced, we only update hash if it's not already set.
    if (model.hash && !force) {
      return;
    }
    const filePath = await store.getModelFullPath(model);
    const hash = await getSHA256Hash(filePath);
    runInAction(() => {
      model.hash = hash;
    });
  }
}
