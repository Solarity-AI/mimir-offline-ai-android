// The memory and storage checks before a model load.
// ModelStore holds the state and calls these functions with itself.

import {Platform, Alert} from 'react-native';
import DeviceInfo from 'react-native-device-info';
import {runInAction} from 'mobx';
import {documentStore, uiStore} from '..';
import {STORAGE_RESERVE_BYTES} from '../../utils/modelStorage';
import {readLiveMemoryState} from '../../services/memory/live';
import {readTotalMemoryLine} from '../../services/memory/budget';
import {CacheType, DraftConfig, Model} from '../../utils/types';
import {
  checkNow,
  need,
  proposeChat,
  residentNow,
  withAdded,
} from '../../services/memory';
import {whisperAsrEngine} from '../../services/asr';
import {isHighEndDevice} from '../../utils/deviceCapabilities';
import {t} from '../../locales';
import {formatBytes} from '../../utils/formatters';
import {resolveUseMmap} from '../../utils/memorySettings';
import {defaultFlashAttnType} from '../../utils/flashAttnCompatibility';
import {
  applyMemoryChanges,
  cleanMappedWeightBytes,
  deviceWorkingSetReserveBytes,
  MemoryChange,
  MemoryEstimateSettings,
  MemoryVerdict,
  memoryBackendFor,
  planLoad,
} from '../../utils/memoryEstimator';

import type {ModelStore} from '../ModelStore';

export const pairedDraftModel = (config?: DraftConfig): Model | undefined =>
  config?.mode === 'paired' ? config.draftModel : undefined;

/** A memory plan with the memory the phone reported free when it was made. */
export type PlannedLoad = MemoryVerdict & {freeBytes?: number};

export type MemoryShortfall = {neededBytes: number; freeBytes: number};

/**
 * Android's free-memory figure (availMem) counts only free and cached pages,
 * not what the OS frees by closing cached background apps, so it can read
 * ~2 GB on a 12 GB phone (upstream #982). Every launch, raise the saved
 * ceiling to at least the total-RAM line; this also heals a low value an
 * earlier launch saved. Never lowers it; an unreadable total changes nothing.
 */
export async function raiseCeilingToTotalMemoryLine(store: ModelStore) {
  const line = await readTotalMemoryLine();
  if (line === undefined) {
    return;
  }
  runInAction(() => {
    if (
      store.availableMemoryCeiling === undefined ||
      line > store.availableMemoryCeiling
    ) {
      store.availableMemoryCeiling = line;
    }
  });
}

/**
 * Check memory/capability requirements and show warning alert if needed.
 * Returns true if user confirms or no warning needed, false if cancelled.
 */
export async function checkMemoryAndConfirm(
  store: ModelStore,
  model: Model,
  isMultimodalInit: boolean,
  projectionModel?: Model,
  draftModel?: Model,
  memoryChanges: MemoryChange[] = [],
  shortfall?: MemoryShortfall,
): Promise<boolean> {
  let hasMemoryIssue = false;
  try {
    const target = await store.prepareMetadataForCheck(model);
    const chat = proposeChat(target, {
      projector: projectionModel,
      draft: draftModel ?? null,
    });
    const memory = await checkNow(
      withAdded(residentNow(), {
        // Both can be loaded without a chat model: a document that is being
        // prepared, a dictation. The memory plan before this check reads
        // free memory, which already leaves them out.
        stt: whisperAsrEngine.residentTier ?? undefined,
        embedBytes: documentStore.loadedSearchModelBytes(),
        chat:
          memoryChanges.length > 0
            ? {...chat, settings: store.plannedEstimateSettings(memoryChanges)}
            : chat,
      }),
      'load',
    );
    if (memory.kind === 'checked') {
      hasMemoryIssue = memory.status !== 'fits';
    } else {
      console.error('Memory check failed:', memory.error);
    }
  } catch (error) {
    console.error('Memory check failed:', error);
  }

  hasMemoryIssue = hasMemoryIssue || shortfall !== undefined;

  const isCapable = isMultimodalInit ? await isHighEndDevice() : true;
  const hasCapabilityIssue = isMultimodalInit && !isCapable;

  if (!hasMemoryIssue && !hasCapabilityIssue) {
    return true; // No warning needed
  }

  console.warn(
    `Device performance warning for model: ${model.name} - Memory: ${hasMemoryIssue}, Capability: ${hasCapabilityIssue}`,
  );

  let title: string;
  let message: string;

  if (hasMemoryIssue && hasCapabilityIssue) {
    title = uiStore.l10n.memory.alerts.combinedWarningTitle;
    message = uiStore.l10n.memory.alerts.combinedWarningMessage;
  } else if (hasMemoryIssue) {
    title = uiStore.l10n.memory.alerts.memoryWarningTitle;
    message = uiStore.l10n.memory.alerts.memoryWarningMessage;
  } else {
    title = uiStore.l10n.memory.alerts.multimodalWarningTitle;
    message = uiStore.l10n.memory.alerts.multimodalWarningMessage;
  }
  if (shortfall) {
    const numbers = t(uiStore.l10n.memory.alerts.freeMemoryNow, {
      needed: formatBytes(shortfall.neededBytes, 1),
      available: formatBytes(shortfall.freeBytes, 1),
    });
    message = `${numbers}\n\n${message}`;
  }

  // Show alert and wait for user decision - this happens OUTSIDE the mutex
  return new Promise<boolean>(resolve => {
    Alert.alert(title, message, [
      {
        text: uiStore.l10n.memory.alerts.cancel,
        style: 'cancel',
        onPress: () => resolve(false),
      },
      {
        text: uiStore.l10n.memory.alerts.continue,
        onPress: () => resolve(true),
      },
    ]);
  });
}

/**
 * Ask before loading on a nearly full phone, where the chat database may fail
 * to save the answer. Returns false only when the user cancels; an unreadable
 * free space never blocks a load.
 */
export async function checkStorageAndConfirm(): Promise<boolean> {
  let freeBytes: number;
  try {
    freeBytes = await DeviceInfo.getFreeDiskStorage('important');
  } catch (error) {
    console.error('Storage check failed:', error);
    return true;
  }
  // Android reports -1 when it cannot read the free space.
  if (!(freeBytes >= 0 && freeBytes < STORAGE_RESERVE_BYTES)) {
    return true;
  }

  return new Promise<boolean>(resolve => {
    Alert.alert(
      uiStore.l10n.storage.lowAtLoadTitle,
      t(uiStore.l10n.storage.lowAtLoadMessage, {
        freeSpace: formatBytes(freeBytes, 0),
      }),
      [
        {
          text: uiStore.l10n.memory.alerts.cancel,
          style: 'cancel',
          onPress: () => resolve(false),
        },
        {
          text: uiStore.l10n.memory.alerts.continue,
          onPress: () => resolve(true),
        },
      ],
    );
  });
}

/** The estimate settings with a memory plan's context, KV and mmap/repack changes. */
export function plannedEstimateSettings(
  store: ModelStore,
  changes: MemoryChange[],
): MemoryEstimateSettings {
  const base = store.memoryEstimateSettings;
  return {
    ...base,
    ...applyMemoryChanges(
      {
        n_ctx: base.n_ctx,
        n_batch: base.n_batch,
        n_ubatch: base.n_ubatch,
        cache_type_k: base.cache_type_k,
        cache_type_v: base.cache_type_v,
        flash_attn_type: base.flash_attn_type,
        n_gpu_layers: base.n_gpu_layers,
        use_mlock: base.use_mlock,
        no_extra_bufts: base.no_extra_bufts,
      },
      changes.filter(change => change.field !== 'useMmap'),
    ),
  } as MemoryEstimateSettings;
}

/**
 * Plan the load against the phone's real live available memory and safe
 * working-set budget. `reclaimableBytes` is added ONLY during Phase 1
 * pre-flight before the previously loaded model is released; Phase 2 re-runs
 * this with `reclaimableBytes = 0` after release + allocator purge.
 */
export async function planMemoryForLoad(
  store: ModelStore,
  model: Model,
  projectionModel?: Model,
  draftConfig?: DraftConfig,
  reclaimableBytes: number = 0,
): Promise<PlannedLoad | undefined> {
  try {
    const live = await readLiveMemoryState();
    if (Platform.OS === 'android' && live?.availableBytes == null) {
      return store.unverifiedMemory();
    }
    if (!live) {
      return undefined;
    }
    const target = await store.prepareMetadataForCheck(model);
    const settings = store.contextInitParams;
    const nGpuLayers = settings.n_gpu_layers ?? 99;
    const nBatch = Math.min(settings.n_batch, settings.n_ctx);
    const tts = residentNow().tts;
    const workingSetBudget =
      live.totalBytes > 0 ? live.totalBytes : (live.availableBytes ?? 0);
    const workingSetReserveBytes =
      live.totalBytes > 0
        ? Math.max(
            live.lowMemThresholdBytes ?? 0,
            deviceWorkingSetReserveBytes(live.totalBytes),
          )
        : live.lowMemThresholdBytes;
    const liveAvailable =
      live.availableBytes !== undefined
        ? Math.min(
            live.totalBytes > 0 ? live.totalBytes : Infinity,
            live.availableBytes + Math.max(0, reclaimableBytes),
          )
        : undefined;
    const verdict = planLoad({
      weightsBytes: target.size,
      metadata: target.ggufMetadata,
      nCtx: settings.n_ctx,
      nBatch,
      nUbatch: Math.min(settings.n_ubatch, nBatch),
      kvType: settings.cache_type_k ?? CacheType.F16,
      kvTypeV: settings.cache_type_v ?? CacheType.F16,
      flashAttn:
        settings.flash_attn_type ??
        defaultFlashAttnType(draftConfig?.mode ?? 'off'),
      nGpuLayers,
      backend: memoryBackendFor(settings.devices, nGpuLayers),
      useMmap: await resolveUseMmap(settings.use_mmap, ''),
      useMlock: Boolean(settings.use_mlock),
      repack: Platform.OS === 'android' && !settings.no_extra_bufts,
      mmprojBytes: projectionModel?.size,
      draftBytes: pairedDraftModel(draftConfig)?.size,
      ttsBytes: tts ? need({tts}).needBytes : 0,
      lowMemThresholdBytes: live.lowMemThresholdBytes,
      workingSetReserveBytes,
      availableBytes: liveAvailable,
      lowMemory: live.lowMemory && reclaimableBytes <= 0,
      budgetBytes: workingSetBudget,
    });
    return {...verdict, freeBytes: live.availableBytes};
  } catch (error) {
    console.error('Memory plan failed:', error);
    return Platform.OS === 'android' ? store.unverifiedMemory() : undefined;
  }
}

/**
 * Memory releasing the loaded model gives back beyond what the OS already
 * reports as available. Clean memory-mapped weights sit in page cache, which
 * available memory already counts, so only the rest is added back.
 */
export function releasableLoadedBytes(store: ModelStore): number {
  const loaded = store.loadedModelBytes ?? 0;
  const settings = store.activeContextSettings;
  const active = store.models.find(m => m.id === store.activeModelId);
  if (!settings || !active) {
    return loaded;
  }
  const nGpuLayers = settings.n_gpu_layers ?? 0;
  const mapped = cleanMappedWeightBytes({
    weightsBytes: active.size,
    metadata: active.ggufMetadata,
    nGpuLayers,
    backend: memoryBackendFor(settings.devices, nGpuLayers),
    useMmap: settings.use_mmap !== 'false',
    useMlock: Boolean(settings.use_mlock),
    repack: Platform.OS === 'android' && !settings.no_extra_bufts,
  });
  return Math.max(0, loaded - mapped);
}

/**
 * The memory a planned load needs and the memory free right now, when the
 * model's files alone are larger than what is free. The planner still admits
 * such a load when closing background apps makes room for it.
 */
export function freeMemoryShortfall(
  store: ModelStore,
  plan: PlannedLoad | undefined,
  fileBytes: number,
  reclaimableBytes: number,
): MemoryShortfall | undefined {
  return plan?.freeBytes !== undefined &&
    fileBytes > plan.freeBytes + Math.max(0, reclaimableBytes)
    ? {neededBytes: plan.peakBytes, freeBytes: plan.freeBytes}
    : undefined;
}

export function unverifiedMemory(): Extract<MemoryVerdict, {kind: 'reject'}> {
  return {
    kind: 'reject',
    peakBytes: 0,
    budgetBytes: 0,
    reason:
      'Mimir could not check available memory — close other apps and retry.',
  };
}

/** Tell the user why a load was refused. Nothing waits on the answer. */
export function showMemoryReject(
  store: ModelStore,
  verdict: Extract<MemoryVerdict, {kind: 'reject'}>,
) {
  Alert.alert(
    uiStore.l10n.memory.alerts.memoryWarningTitle,
    verdict.budgetBytes === 0
      ? verdict.reason
      : verdict.reason.startsWith('Memory is critically low')
        ? t(uiStore.l10n.memory.alerts.criticallyLowMessage, {
            available: formatBytes(verdict.budgetBytes, 1),
          })
        : t(uiStore.l10n.memory.alerts.loadRejectedMessage, {
            needed: formatBytes(verdict.peakBytes, 1),
            available: formatBytes(verdict.budgetBytes, 1),
          }),
    [{text: uiStore.l10n.common.ok}],
  );
}
