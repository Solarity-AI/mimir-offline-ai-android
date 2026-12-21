/**
 * Pre-download memory fit evaluation using the memory planner (`planLoad`) in
 * `src/utils/memoryEstimator.ts`.
 *
 * Gives every downloadable entry:
 * - its real total size (all split parts summed, plus vision projector when enabled)
 * - the phone's total memory beside it
 * - one of 3 plain verdicts: `fits`, `fits_smaller_context`, or `will_not_fit`
 * - whether 1-tap download is permitted (blocked on `will_not_fit`)
 * - sort rank so entries that fit always appear first.
 */

import {Platform} from 'react-native';

import {
  MemoryPlanInput,
  MemoryVerdict,
  deviceWorkingSetReserveBytes,
  memoryBackendFor,
  freeMemoryAtSettings,
  planLoad,
} from './memoryEstimator';
import {getModelFileTotalSize, isModelFileSizeComplete} from './hf';
import {
  getVisionModelSizeBreakdown,
  isProjectionModel,
  isVisionRepo,
} from './multimodalHelpers';
import {
  CacheType,
  ContextInitParams,
  GGUFMetadata,
  HuggingFaceModel,
  ModelFile,
} from './types';

export type PreDownloadFitKind =
  | 'fits'
  | 'fits_smaller_context'
  | 'will_not_fit'
  | 'unknown';

export interface PreDownloadFitAssessment {
  kind: PreDownloadFitKind;
  /** Sort rank: 0 = fits, 1 = fits with smaller context, 2 = unknown, 3 = will not fit. */
  sortRank: number;
  /** True when 1-tap download is allowed (false for `will_not_fit`). */
  canOneTapDownload: boolean;
  /** Total model weights across all split parts (bytes). */
  weightsBytes: number;
  /** Optional bundled vision projector size (bytes). */
  mmprojBytes: number;
  /** Real total download size = weightsBytes + mmprojBytes. */
  totalDownloadBytes: number;
  /** Device total memory (bytes), if known. */
  deviceMemoryBytes?: number;
  /** Planned peak resident memory (bytes) from `planLoad`. */
  peakBytes?: number;
  /** Estimated free RAM needed without any automatic setting reductions. */
  freeBytesAtSettings?: number;
  /** Suggested smaller context when `kind === 'fits_smaller_context'`. */
  suggestedCtx?: number;
  /** Raw planner verdict when computed. */
  plannerVerdict?: MemoryVerdict;
  /** Plain-English explanation of the verdict. */
  reason: string;
}

export interface PreDownloadFitOptions {
  /** Device total memory in bytes (e.g. 11.65e9 on Galaxy S25 Ultra). */
  deviceMemoryBytes?: number;
  /** Android memory snapshot, shared with the pre-load planner. */
  availableBytes?: number;
  lowMemory?: boolean;
  lowMemThresholdBytes?: number;
  /** Current user context init settings (defaults used when omitted). */
  contextInitParams?: Partial<ContextInitParams>;
  /** Override OS platform for testing. */
  platformOS?: string;
  /** Whether to include the recommended vision projector size. */
  includeVisionProjector?: boolean;
}

// Working-set headroom is shared with `planLoad` via `deviceWorkingSetBudgetBytes`.

/**
 * Conservative synthetic GGUF metadata used ONLY before a file is downloaded
 * when neither remote header probe nor full metadata is available yet.
 * Lets `planLoad` compute realistic KV cache scaling across context sizes
 * (so borderline models produce `fits_smaller_context` instead of jumping
 * blindly between `fits` and `will_not_fit`).
 */
export function estimateMetadataForPreDownload(
  weightsBytes: number,
  probed?: Partial<GGUFMetadata>,
  paramsHint?: number,
): GGUFMetadata | undefined {
  if (!(weightsBytes > 0)) {
    return undefined;
  }

  // If the remote header gave us real layer & head dimensions, use them.
  if (
    probed?.architecture &&
    probed.n_layers &&
    probed.n_embd &&
    probed.n_head &&
    probed.n_layers > 0 &&
    probed.n_embd > 0 &&
    probed.n_head > 0
  ) {
    const headDim = Math.max(32, Math.floor(probed.n_embd / probed.n_head));
    return {
      architecture: probed.architecture,
      n_layers: probed.n_layers,
      n_embd: probed.n_embd,
      n_head: probed.n_head,
      n_head_kv:
        probed.n_head_kv && probed.n_head_kv > 0
          ? probed.n_head_kv
          : Math.min(8, probed.n_head),
      n_vocab: probed.n_vocab && probed.n_vocab > 0 ? probed.n_vocab : 128_000,
      n_embd_head_k: probed.n_embd_head_k ?? headDim,
      n_embd_head_v: probed.n_embd_head_v ?? headDim,
      context_length: probed.context_length,
    };
  }

  // Scale synthetic GQA geometry from parameter count (if known) or Q4 weights (~0.6 B/param).
  const approxParams =
    paramsHint && paramsHint > 0 ? paramsHint : weightsBytes / 0.6;
  const billions = approxParams / 1e9;

  if (billions <= 2) {
    return {
      architecture: 'estimated',
      n_layers: 24,
      n_embd: 2048,
      n_head: 16,
      n_head_kv: 4,
      n_vocab: 128_000,
      n_embd_head_k: 128,
      n_embd_head_v: 128,
    };
  }
  if (billions <= 5) {
    return {
      architecture: 'estimated',
      n_layers: 32,
      n_embd: 3072,
      n_head: 24,
      n_head_kv: 8,
      n_vocab: 128_000,
      n_embd_head_k: 128,
      n_embd_head_v: 128,
    };
  }
  if (billions <= 10) {
    return {
      architecture: 'estimated',
      n_layers: 36,
      n_embd: 4096,
      n_head: 32,
      n_head_kv: 8,
      n_vocab: 128_000,
      n_embd_head_k: 128,
      n_embd_head_v: 128,
    };
  }
  return {
    architecture: 'estimated',
    n_layers: 48,
    n_embd: 5120,
    n_head: 40,
    n_head_kv: 8,
    n_vocab: 128_000,
    n_embd_head_k: 128,
    n_embd_head_v: 128,
  };
}

/**
 * Evaluates whether a HuggingFace model entry (single-file or grouped split)
 * fits the device's memory BEFORE download, delegating the fit math to
 * `planLoad` in `src/utils/memoryEstimator.ts`.
 */
export function evaluatePreDownloadFit(
  modelFile: ModelFile,
  hfModel: Pick<HuggingFaceModel, 'siblings' | 'specs'>,
  options: PreDownloadFitOptions = {},
): PreDownloadFitAssessment {
  // A split with a part of unknown size has no real total yet: judging the
  // known parts alone would call a model that is too big a fit.
  const weightsBytes = isModelFileSizeComplete(modelFile)
    ? (getModelFileTotalSize(modelFile) ?? 0)
    : 0;
  const includeVision = options.includeVisionProjector ?? true;

  let mmprojBytes = 0;
  if (
    includeVision &&
    !isProjectionModel(modelFile.rfilename) &&
    isVisionRepo(hfModel.siblings || [])
  ) {
    const breakdown = getVisionModelSizeBreakdown(
      {...modelFile, size: weightsBytes},
      hfModel as HuggingFaceModel,
    );
    if (breakdown.hasProjection) {
      mmprojBytes = breakdown.projectionSize;
    }
  }

  const totalDownloadBytes = weightsBytes + mmprojBytes;
  const deviceMemoryBytes = options.deviceMemoryBytes;

  if (!(weightsBytes > 0) || !(deviceMemoryBytes && deviceMemoryBytes > 0)) {
    return {
      kind: 'unknown',
      sortRank: 2,
      canOneTapDownload: true,
      weightsBytes,
      mmprojBytes,
      totalDownloadBytes,
      deviceMemoryBytes,
      reason: 'Size or device memory is not ready yet.',
    };
  }

  const os = options.platformOS ?? Platform.OS;
  const settings = options.contextInitParams;
  const nCtx = settings?.n_ctx ?? 4096;
  const nBatch = Math.min(settings?.n_batch ?? 512, nCtx);
  const nUbatch = Math.min(settings?.n_ubatch ?? 512, nBatch);
  const nGpuLayers = settings?.n_gpu_layers ?? (os === 'ios' ? 99 : 0);
  const backend = memoryBackendFor(settings?.devices, nGpuLayers, os);
  const useMmap =
    settings?.use_mmap === 'true'
      ? true
      : settings?.use_mmap === 'false'
        ? false
        : true;
  const repack = os === 'android' && settings?.no_extra_bufts === false;
  const workingSetReserveBytes = deviceWorkingSetReserveBytes(
    deviceMemoryBytes,
    os,
  );

  const metadata = estimateMetadataForPreDownload(
    weightsBytes,
    modelFile.ggufMetadata,
    hfModel.specs?.gguf?.total,
  );

  const planInput: MemoryPlanInput = {
    weightsBytes,
    metadata,
    nCtx,
    nBatch,
    nUbatch,
    kvType: settings?.cache_type_k ?? CacheType.F16,
    kvTypeV: settings?.cache_type_v ?? CacheType.F16,
    flashAttn: settings?.flash_attn_type,
    nGpuLayers,
    backend,
    useMmap,
    useMlock: Boolean(settings?.use_mlock),
    repack,
    mmprojBytes: mmprojBytes > 0 ? mmprojBytes : undefined,
    workingSetReserveBytes: Math.max(
      workingSetReserveBytes,
      options.lowMemThresholdBytes ?? 0,
    ),
    availableBytes: options.availableBytes,
    lowMemory: options.lowMemory,
    lowMemThresholdBytes: options.lowMemThresholdBytes,
    budgetBytes: deviceMemoryBytes,
  };

  const verdict = planLoad(planInput);
  const freeBytesAtSettings = freeMemoryAtSettings(planInput);

  if (verdict.kind === 'admit') {
    return {
      kind: 'fits',
      sortRank: 0,
      canOneTapDownload: true,
      weightsBytes,
      mmprojBytes,
      totalDownloadBytes,
      deviceMemoryBytes,
      peakBytes: verdict.peakBytes,
      freeBytesAtSettings,
      plannerVerdict: verdict,
      reason: 'Fits in this phone’s memory at default settings.',
    };
  }

  if (verdict.kind === 'downgrade') {
    const ctxChange = verdict.changes.find(c => c.field === 'ctx');
    const suggestedCtx =
      ctxChange && typeof ctxChange.to === 'number' ? ctxChange.to : undefined;
    return {
      kind: 'fits_smaller_context',
      sortRank: 1,
      canOneTapDownload: true,
      weightsBytes,
      mmprojBytes,
      totalDownloadBytes,
      deviceMemoryBytes,
      peakBytes: verdict.peakBytes,
      freeBytesAtSettings,
      suggestedCtx,
      plannerVerdict: verdict,
      reason: suggestedCtx
        ? `Fits with a smaller context (${suggestedCtx} tokens).`
        : 'Fits with a smaller context or lighter memory settings.',
    };
  }

  return {
    kind: 'will_not_fit',
    sortRank: 3,
    canOneTapDownload: false,
    weightsBytes,
    mmprojBytes,
    totalDownloadBytes,
    deviceMemoryBytes,
    peakBytes: verdict.peakBytes,
    freeBytesAtSettings,
    plannerVerdict: verdict,
    reason: verdict.reason,
  };
}

/**
 * Sorts HuggingFace model entries so those that fit come first, then entries
 * that fit with a smaller context, then unknown, and entries that will not fit
 * last. Preserves original order within each group.
 */
export function sortModelFilesByFit(
  files: ModelFile[],
  hfModel: Pick<HuggingFaceModel, 'siblings' | 'specs'>,
  options: PreDownloadFitOptions = {},
): Array<{file: ModelFile; fit: PreDownloadFitAssessment}> {
  return files
    .map((file, index) => ({
      file,
      index,
      fit: evaluatePreDownloadFit(file, hfModel, options),
    }))
    .sort((a, b) => {
      if (a.fit.sortRank !== b.fit.sortRank) {
        return a.fit.sortRank - b.fit.sortRank;
      }
      return a.index - b.index;
    })
    .map(({file, fit}) => ({file, fit}));
}
