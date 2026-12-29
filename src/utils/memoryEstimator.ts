import {Platform} from 'react-native';
import {
  Model,
  GGUFMetadata,
  ContextInitParams,
  CacheType,
  ModelType,
} from './types';
import {FlashAttnType, defaultFlashAttnType} from './flashAttnCompatibility';
import {
  classifyGGUFMetadata,
  extractGGUFMetadataHintsFromInfo,
} from './ggufClassification';
import type {GGUFEmbeddingTensors} from './ggufHeader';
import type {Tier} from '../services/deviceRules/types';

export const GGUF_METADATA_VERSION = 2;

// llama.cpp refuses a GGUF with more layers than this at load.
const MAX_LAYERS = 512;
const MAX_PER_LAYER_VALUE = 2 ** 20;
const MAX_EMBEDDING = 2 ** 20;
const MAX_VOCAB = 2 ** 24;
const KV_CELL_PADDING = 256;
const F32_BYTES = 4;

// Process memory above llama.cpp's buffers at load: measured 170-451 B per
// vocabulary token across 12 GGUFs, the same at every context size.
const NON_BUFFER_BYTES_PER_VOCAB_TOKEN = 384;
export const PRE_PROBE_FIT_MARGIN = 1.05;
const PROJECTOR_AND_DRAFT_OVERHEAD = 1.1;
const Q8_0_BYTES_PER_WEIGHT = 34 / 32;
const MAX_SAFE_BYTES = 2 ** 53;
const RUNTIME_OVERHEAD_WITHOUT_METADATA = 1.2;

// Layer layouts llama.cpp hard-codes per architecture when the GGUF omits them.
const DEFAULT_SWA_PERIOD: Record<string, number> = {
  gemma2: 2,
  gemma3: 6,
  gemma3n: 5,
};
// ggml_type ids a GGUF may carry (`ggml.h`).
const KNOWN_GGML_TYPES = new Set([
  0, 1, 2, 3, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22,
  23, 24, 25, 26, 27, 28, 29, 30, 34, 35, 39, 40, 41, 42, 43,
]);

// Types the ARM CPU backend repacks (`repack.cpp`, NEON with dotprod or
// i8mm), with their block layout and the row multiple the repack needs.
const ARM_REPACKED_TYPES: Record<
  number,
  {blockWeights: number; blockBytes: number; rowMultiple: number}
> = {
  2: {blockWeights: 32, blockBytes: 18, rowMultiple: 4}, // Q4_0
  8: {blockWeights: 32, blockBytes: 34, rowMultiple: 4}, // Q8_0
  12: {blockWeights: 256, blockBytes: 144, rowMultiple: 8}, // Q4_K
  13: {blockWeights: 256, blockBytes: 176, rowMultiple: 8}, // Q5_K
  14: {blockWeights: 256, blockBytes: 210, rowMultiple: 8}, // Q6_K
  20: {blockWeights: 32, blockBytes: 18, rowMultiple: 4}, // IQ4_NL
  39: {blockWeights: 32, blockBytes: 17, rowMultiple: 4}, // MXFP4
  41: {blockWeights: 128, blockBytes: 18, rowMultiple: 4}, // Q1_0
};

const DEFAULT_FULL_ATTENTION_INTERVAL: Record<string, number> = {
  qwen35: 4,
  qwen35moe: 4,
  qwen3next: 4,
};

type GGUFInfo = Record<string, unknown>;

function toNumber(value: unknown): number | undefined {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
}

const positive = (value: number | undefined) =>
  value !== undefined && value > 0 ? value : undefined;

const nonNegative = (value: number | undefined) =>
  value !== undefined && value >= 0 ? value : undefined;

const positiveInteger = (value: number | undefined) =>
  value !== undefined && Number.isInteger(value) && value > 0
    ? value
    : undefined;

const nonNegativeInteger = (value: number | undefined) =>
  value !== undefined && Number.isInteger(value) && value >= 0
    ? value
    : undefined;

const isLayerValue = (value: number | undefined): value is number =>
  value !== undefined && value >= 0 && value <= MAX_PER_LAYER_VALUE;

const isArrayText = (value: unknown) =>
  typeof value === 'string' && value.trim().startsWith('[');

/**
 * A per-layer GGUF value: `"[a, b, ...]"` with exactly one entry per layer, or
 * a scalar that applies to every layer. Anything else is undefined.
 */
function toPerLayer(value: unknown, layers: number): number[] | undefined {
  if (isArrayText(value)) {
    const text = (value as string).trim();
    if (!text.endsWith(']')) {
      return undefined;
    }
    const entries = text
      .slice(1, -1)
      .split(',')
      .map(entry => entry.trim())
      .map(entry =>
        entry === 'true' ? 1 : entry === 'false' ? 0 : toNumber(entry),
      );
    return entries.length === layers && entries.every(isLayerValue)
      ? entries
      : undefined;
  }
  const scalar = toNumber(value);
  return isLayerValue(scalar) ? new Array(layers).fill(scalar) : undefined;
}

const isValidPerLayer = (values: unknown, layers: number) =>
  Array.isArray(values) &&
  values.length === layers &&
  values.every(v => typeof v === 'number' && isLayerValue(v));

/**
 * GGUF metadata as llama.rn's `loadLlamaModelInfo` returns it (every value a
 * string, arrays as text, tokenizer arrays as `<key>.length`).
 */
export function parseGGUFMetadata(info: GGUFInfo): GGUFMetadata | undefined {
  const declaredArchitecture = info['general.architecture'];
  const architecture =
    typeof declaredArchitecture === 'string' && declaredArchitecture
      ? declaredArchitecture
      : 'llama';
  const raw = (field: string) => info[`${architecture}.${field}`];
  const num = (field: string) => toNumber(raw(field));

  const n_layers = num('block_count');
  const n_embd = positive(num('embedding_length'));
  if (
    n_layers === undefined ||
    !Number.isInteger(n_layers) ||
    n_layers <= 0 ||
    n_layers > MAX_LAYERS ||
    n_embd === undefined
  ) {
    return undefined;
  }

  const heads = toPerLayer(raw('attention.head_count'), n_layers);
  const n_head = heads ? Math.max(...heads) : 0;
  if (!heads || n_head <= 0) {
    return undefined;
  }

  const headCountKv = raw('attention.head_count_kv');
  const kvHeads =
    headCountKv === undefined || headCountKv === null
      ? [n_head]
      : toPerLayer(headCountKv, n_layers);
  const n_head_kv = kvHeads ? Math.max(...kvHeads) : 0;
  const n_head_kv_layers =
    kvHeads && isArrayText(headCountKv) ? kvHeads : undefined;

  const feedForward = toPerLayer(raw('feed_forward_length'), n_layers);
  const headDim = Math.floor(n_embd / (heads[0] || n_head));

  const swaPattern = raw('attention.sliding_window_pattern');
  const sharedKvLayers = positiveInteger(num('attention.shared_kv_layers'));

  const hints = extractGGUFMetadataHintsFromInfo(info);
  const parsed: GGUFMetadata = {
    metadataVersion: GGUF_METADATA_VERSION,
    architecture,
    general_type: hints.general_type,
    general_tags: hints.general_tags,
    has_vision_encoder: hints.has_vision_encoder,
    has_audio_encoder: hints.has_audio_encoder,
    projector_type: hints.projector_type,
    adapter_type: hints.adapter_type,
    has_target_layers: hints.has_target_layers,
    split_no: hints.split_no,
    split_count: hints.split_count,
    n_layers,
    n_embd,
    n_head,
    n_head_kv,
    n_head_kv_layers,
    n_vocab:
      positive(num('vocab_size')) ??
      positive(toNumber(info['tokenizer.ggml.tokens.length'])) ??
      0,
    n_embd_head_k: positive(num('attention.key_length')) ?? headDim,
    n_embd_head_v: positive(num('attention.value_length')) ?? headDim,
    n_embd_head_k_swa: positive(num('attention.key_length_swa')),
    n_embd_head_v_swa: positive(num('attention.value_length_swa')),
    sliding_window: nonNegative(num('attention.sliding_window')),
    sliding_window_pattern: isArrayText(swaPattern)
      ? toPerLayer(swaPattern, n_layers)
      : nonNegativeInteger(toNumber(swaPattern)),
    recurrent_layers: toPerLayer(raw('attention.recurrent_layers'), n_layers),
    full_attention_interval: positiveInteger(num('full_attention_interval')),
    shared_kv_layers:
      sharedKvLayers !== undefined && sharedKvLayers < n_layers
        ? sharedKvLayers
        : undefined,
    shortconv_l_cache: positiveInteger(num('shortconv.l_cache')),
    ssm_conv_kernel: positiveInteger(num('ssm.conv_kernel')),
    ssm_state_size: positiveInteger(num('ssm.state_size')),
    ssm_group_count: positiveInteger(num('ssm.group_count')),
    ssm_inner_size: positiveInteger(num('ssm.inner_size')),
    n_ff: feedForward ? positive(Math.max(...feedForward)) : undefined,
    context_length: nonNegative(num('context_length')),
    nextn_predict_layers: nonNegative(num('nextn_predict_layers')) ?? 0,
    embedding_length_out: nonNegative(num('embedding_length_out')),
  };
  const roleVerdict = classifyGGUFMetadata(parsed);
  if (roleVerdict) {
    parsed.ggufRole = roleVerdict.role;
  }
  return parsed;
}

/**
 * Whether a downloaded model's stored metadata is missing or predates the
 * current parse, so its header should be read again.
 */
export function needsGGUFMetadata(model: Model): boolean {
  return (
    model.isDownloaded &&
    model.modelType !== ModelType.PROJECTION &&
    (!model.ggufMetadata ||
      (model.ggufMetadata.metadataVersion ?? 1) < GGUF_METADATA_VERSION)
  );
}

/**
 * Bytes of the second `token_embd` copy llama.cpp keeps on an Android CPU
 * load: a GGUF without `output.weight` reuses the embedding as the output
 * matrix, and the CPU backend repacks that use into its own buffer. 0 when
 * nothing is repacked; undefined when the descriptor cannot be trusted.
 */
export function tiedEmbeddingBytes(
  tensors: GGUFEmbeddingTensors,
  modelSize: number,
): number | undefined {
  const embedding = tensors.tokenEmbd;
  if (
    !embedding ||
    !KNOWN_GGML_TYPES.has(embedding.type) ||
    embedding.dims.length < 1 ||
    embedding.dims.length > 4 ||
    !embedding.dims.every(
      dim => Number.isInteger(dim) && dim > 0 && dim <= MAX_SAFE_BYTES,
    ) ||
    embedding.dims.reduce((product, dim) => product * dim, 1) > MAX_SAFE_BYTES
  ) {
    return undefined;
  }
  const layout = ARM_REPACKED_TYPES[embedding.type];
  if (tensors.hasOutput || !layout) {
    return 0;
  }
  const [rowWeights, ...rest] = embedding.dims;
  if (rowWeights % layout.blockWeights !== 0) {
    return undefined;
  }
  const rows = rest.reduce((product, dim) => product * dim, 1);
  const bytes = (rowWeights / layout.blockWeights) * layout.blockBytes * rows;
  if (bytes > MAX_SAFE_BYTES || bytes > modelSize) {
    return undefined;
  }
  return (rest[0] ?? 1) % layout.rowMultiple === 0 ? bytes : 0;
}

// Guards against corrupted metadata persisted by older app versions.
export function isValidGGUFMetadata(metadata: GGUFMetadata): boolean {
  const requiredFields = [
    metadata.n_layers,
    metadata.n_embd,
    metadata.n_head,
    metadata.n_head_kv,
    metadata.n_vocab,
    metadata.n_embd_head_k,
    metadata.n_embd_head_v,
  ];

  return (
    requiredFields.every(
      value => typeof value === 'number' && Number.isFinite(value) && value > 0,
    ) &&
    Number.isInteger(metadata.n_layers) &&
    metadata.n_layers <= MAX_LAYERS &&
    metadata.n_embd <= MAX_EMBEDDING &&
    metadata.n_vocab <= MAX_VOCAB &&
    [
      metadata.n_head,
      metadata.n_head_kv,
      metadata.n_embd_head_k,
      metadata.n_embd_head_v,
    ].every(value => value <= MAX_PER_LAYER_VALUE) &&
    (metadata.n_head_kv_layers === undefined ||
      isValidPerLayer(metadata.n_head_kv_layers, metadata.n_layers))
  );
}

// Sizes mirror llama.cpp's cache types.
export function getKVCacheTypeBytes(cacheType: string): number {
  const typeMap: Record<string, number> = {
    f32: 4.0,
    f16: 2.0,
    bf16: 2.0,
    q8_0: 1.0625, // 34/32
    q4_0: 0.5625, // 18/32
    q4_1: 0.625, // 20/32
    q5_0: 0.6875, // 22/32
    q5_1: 0.75, // 24/32
  };
  return typeMap[cacheType.toLowerCase()] || 2.0; // Default to f16
}

type LayerKind = 'global' | 'swa' | 'recurrent' | 'none';

interface LayerPlan {
  kinds: LayerKind[];
  headsKv: number[];
}

const perLayerOrUndefined = (values: unknown, layers: number) =>
  isValidPerLayer(values, layers) ? (values as number[]) : undefined;

function recurrentLayerTest(
  metadata: GGUFMetadata,
  headsKv: number[],
): (il: number) => boolean {
  const recurrent = perLayerOrUndefined(
    metadata.recurrent_layers,
    metadata.n_layers,
  );
  if (recurrent) {
    return il => recurrent[il] > 0;
  }
  const interval =
    positiveInteger(metadata.full_attention_interval) ??
    DEFAULT_FULL_ATTENTION_INTERVAL[metadata.architecture];
  if (interval) {
    return il => (il + 1) % interval !== 0;
  }
  return il => headsKv[il] === 0;
}

function swaLayerTest(metadata: GGUFMetadata): (il: number) => boolean {
  if (!(Number(metadata.sliding_window) > 0)) {
    return () => false;
  }
  const pattern = perLayerOrUndefined(
    metadata.sliding_window_pattern,
    metadata.n_layers,
  );
  if (pattern) {
    return il => pattern[il] > 0;
  }
  const period =
    nonNegativeInteger(
      typeof metadata.sliding_window_pattern === 'number'
        ? metadata.sliding_window_pattern
        : undefined,
    ) ?? DEFAULT_SWA_PERIOD[metadata.architecture];
  if (period === undefined) {
    return () => false;
  }
  return il => period === 0 || il % period < period - 1;
}

function planLayers(metadata: GGUFMetadata): LayerPlan {
  const nextn = Number(metadata.nextn_predict_layers) || 0;
  const layers =
    nextn > 0 && nextn < metadata.n_layers
      ? metadata.n_layers - nextn
      : metadata.n_layers;
  const headsKv = Array.from(
    {length: layers},
    (_, il) => metadata.n_head_kv_layers?.[il] ?? metadata.n_head_kv,
  );
  const isRecurrent = recurrentLayerTest(metadata, headsKv);
  const isSwa = swaLayerTest(metadata);
  const shared = positiveInteger(metadata.shared_kv_layers);
  const firstSharedLayer =
    shared !== undefined && shared < metadata.n_layers
      ? metadata.n_layers - shared
      : metadata.n_layers;
  const kinds = headsKv.map<LayerKind>((heads, il) => {
    if (isRecurrent(il)) {
      return 'recurrent';
    }
    if (heads === 0 || il >= firstSharedLayer) {
      return 'none';
    }
    return isSwa(il) ? 'swa' : 'global';
  });
  return {kinds, headsKv};
}

const padCells = (cells: number) =>
  Math.ceil(cells / KV_CELL_PADDING) * KV_CELL_PADDING;

const effectiveUbatch = (settings: ContextInitParams) =>
  Math.min(settings.n_ubatch, settings.n_batch, settings.n_ctx);

function kvCells(
  metadata: GGUFMetadata,
  settings: ContextInitParams,
): Record<'global' | 'swa', number> {
  const global = padCells(settings.n_ctx);
  const window = Number(metadata.sliding_window) || 0;
  return {
    global,
    swa: Math.min(global, padCells(window + effectiveUbatch(settings))),
  };
}

function kvBytes(
  metadata: GGUFMetadata,
  settings: ContextInitParams,
  typeK: string,
  typeV: string,
): number {
  const {kinds, headsKv} = planLayers(metadata);
  const cells = kvCells(metadata, settings);
  const bytesK = getKVCacheTypeBytes(typeK);
  const bytesV = getKVCacheTypeBytes(typeV);
  const bytesPerHead = {
    global: metadata.n_embd_head_k * bytesK + metadata.n_embd_head_v * bytesV,
    swa:
      (Number(metadata.n_embd_head_k_swa) || metadata.n_embd_head_k) * bytesK +
      (Number(metadata.n_embd_head_v_swa) || metadata.n_embd_head_v) * bytesV,
  };
  return kinds.reduce(
    (sum, kind, il) =>
      kind === 'global' || kind === 'swa'
        ? sum + cells[kind] * headsKv[il] * bytesPerHead[kind]
        : sum,
    0,
  );
}

function recurrentStateBytes(metadata: GGUFMetadata): number {
  const recurrentLayers = planLayers(metadata).kinds.filter(
    kind => kind === 'recurrent',
  ).length;
  const lCache = positiveInteger(metadata.shortconv_l_cache);
  const shortConv = lCache ? metadata.n_embd * (lCache - 1) : 0;
  const dConv = positiveInteger(metadata.ssm_conv_kernel);
  const dState = positiveInteger(metadata.ssm_state_size);
  const dInner = positiveInteger(metadata.ssm_inner_size);
  const nGroup = positiveInteger(metadata.ssm_group_count) ?? 1;
  const ssm =
    dConv && dState && dInner
      ? (dConv - 1) * (dInner + 2 * nGroup * dState) + dState * dInner
      : 0;
  return recurrentLayers * (shortConv + ssm) * F32_BYTES;
}

function computeBytes(
  metadata: GGUFMetadata,
  settings: ContextInitParams,
  countsAttentionMatrix: boolean,
): number {
  const ubatch = effectiveUbatch(settings);
  const {kinds} = planLayers(metadata);
  const cells = kvCells(metadata, settings);
  const hasGlobal = kinds.includes('global');
  const hasSwa = kinds.includes('swa');
  const largestCells = hasGlobal ? cells.global : hasSwa ? cells.swa : 0;
  const attentionMatrix = countsAttentionMatrix
    ? largestCells * metadata.n_head * ubatch * F32_BYTES
    : 0;
  const maskCells =
    hasGlobal || hasSwa ? cells.global + (hasSwa ? cells.swa : 0) : 0;
  const mask = maskCells * ubatch * (countsAttentionMatrix ? 4 : 2);
  const feedForward = Number(metadata.n_ff) || 4 * metadata.n_embd;
  const graph = (2 * feedForward + 2 * metadata.n_embd) * ubatch * F32_BYTES;
  // The CPU backend only pages in what the graph writes, and chat writes one
  // logits row per ubatch. Metal keeps its whole reserved buffer resident.
  if (Platform.OS === 'ios') {
    const logits = metadata.n_vocab * ubatch * F32_BYTES;
    return Math.max(logits, attentionMatrix) + mask + graph;
  }
  return attentionMatrix + mask + graph + metadata.n_vocab * F32_BYTES;
}

function tiedCopyBytes(
  model: Model,
  metadata: GGUFMetadata,
  settings: ContextInitParams,
): number {
  if (Platform.OS === 'ios' || settings.no_extra_bufts) {
    return 0;
  }
  const scanned = metadata.tied_embd_bytes;
  if (
    typeof scanned === 'number' &&
    Number.isFinite(scanned) &&
    scanned >= 0 &&
    scanned <= model.size
  ) {
    return scanned;
  }
  return Math.min(
    metadata.n_vocab * metadata.n_embd * Q8_0_BYTES_PER_WEIGHT,
    model.size,
  );
}

function resolveFlashAttn(
  settings: ContextInitParams,
  hasPairedDraft: boolean,
): FlashAttnType {
  return (
    settings.flash_attn_type ??
    defaultFlashAttnType(hasPairedDraft ? 'paired' : 'off')
  );
}

// Without flash attention llama.cpp materialises the full attention matrix in
// the compute buffer. `auto` is counted where it may resolve off.
const countsAttentionMatrix = (flashAttn: FlashAttnType) =>
  flashAttn === 'off' || (flashAttn === 'auto' && Platform.OS !== 'ios');

export function stateCacheBudgetMb(tier: Tier | null): number {
  return tier === null || tier === 'low' ? 64 : 160;
}

export type MemoryEstimateSettings = ContextInitParams & {
  state_cache_budget_mb: number;
};

function ggufNeed(
  model: Model,
  metadata: GGUFMetadata,
  settings: MemoryEstimateSettings,
  projectionModel: Model | undefined,
  draftModel: Model | undefined,
): number {
  const flashAttn = resolveFlashAttn(settings, draftModel !== undefined);
  const buffers =
    model.size +
    tiedCopyBytes(model, metadata, settings) +
    kvBytes(
      metadata,
      settings,
      settings.cache_type_k || CacheType.F16,
      settings.cache_type_v || CacheType.F16,
    ) +
    recurrentStateBytes(metadata) +
    computeBytes(metadata, settings, countsAttentionMatrix(flashAttn));
  const headroom = metadata.n_vocab * NON_BUFFER_BYTES_PER_VOCAB_TOKEN;

  // A paired draft runs with its own KV cache, sized by the target's n_ctx —
  // there is no separate draft n_ctx.
  const draftKv =
    draftModel?.ggufMetadata && isValidGGUFMetadata(draftModel.ggufMetadata)
      ? kvBytes(
          draftModel.ggufMetadata,
          settings,
          settings.spec_draft_cache_type_k || CacheType.F16,
          flashAttn === 'off'
            ? CacheType.F16
            : settings.spec_draft_cache_type_v || CacheType.F16,
        )
      : 0;

  const checkpointBytes =
    Number(metadata.sliding_window) > 0
      ? settings.state_cache_budget_mb * 1024 * 1024
      : 0;

  return (
    buffers +
    headroom +
    (projectionModel?.size || 0) * PROJECTOR_AND_DRAFT_OVERHEAD +
    ((draftModel?.size || 0) + draftKv) * PROJECTOR_AND_DRAFT_OVERHEAD +
    checkpointBytes
  );
}

export function getModelMemoryRequirement(
  model: Model,
  projectionModel?: Model,
  contextSettings?: MemoryEstimateSettings,
  draftModel?: Model,
): number {
  if (
    model.ggufMetadata &&
    contextSettings &&
    isValidGGUFMetadata(model.ggufMetadata)
  ) {
    const need = ggufNeed(
      model,
      model.ggufMetadata,
      contextSettings,
      projectionModel,
      draftModel,
    );
    if (Number.isFinite(need) && need >= model.size) {
      return need * PRE_PROBE_FIT_MARGIN;
    }
  }

  const totalSize =
    model.size + (projectionModel?.size || 0) + (draftModel?.size || 0);
  return totalSize * RUNTIME_OVERHEAD_WITHOUT_METADATA;
}

// --- Load planner ---------------------------------------------------------

const MiB = 1024 * 1024;

/** The context `planLoad` never shrinks below. */
export const PLAN_MIN_CTX = 2048;

/** Free memory the planner always leaves: max(lowMemThreshold, this floor). */
export const PLAN_RESERVE_FLOOR_BYTES = 600 * MiB;

/**
 * Share of physical RAM kept for the OS, kernel and system UI when computing a
 * device's maximum safe working set for a clean memory-mapped model.
 */
export const ANDROID_OS_HEADROOM_SHARE = 0.28;
export const IOS_OS_HEADROOM_SHARE = 0.25;

/**
 * Physical RAM reserved for the OS, kernel and system UI when checking whether
 * a model's total working set fits a device of `totalBytes` physical RAM.
 */
export function deviceWorkingSetReserveBytes(
  totalBytes: number,
  os: string = Platform.OS,
): number {
  if (!(totalBytes > 0) || !Number.isFinite(totalBytes)) {
    return PLAN_RESERVE_FLOOR_BYTES;
  }
  const share =
    os === 'android' ? ANDROID_OS_HEADROOM_SHARE : IOS_OS_HEADROOM_SHARE;
  return Math.max(PLAN_RESERVE_FLOOR_BYTES, Math.round(totalBytes * share));
}

/**
 * Share of physical RAM Android can still hand the foreground app on top of
 * what it reports as available, by dropping cached background apps. Everything
 * a load keeps resident (memory-mapped weights included) must fit inside
 * available memory plus this share, or the phone thrashes and kills the app.
 */
export const BACKGROUND_EVICTABLE_SHARE = 0.2;

export type MemoryBackend = 'cpu' | 'gpu' | 'npu';

/**
 * Scratch each backend holds beside the weights and KV cache (compute graph,
 * staging, driver allocations). Starting guesses, not measurements: the
 * device gate compares the planner's peak to measured peaks and these are
 * the first values to calibrate.
 */
export const BACKEND_SCRATCH_BYTES: Record<MemoryBackend, number> = {
  cpu: 128 * MiB,
  gpu: 384 * MiB,
  npu: 256 * MiB,
};

/**
 * Extra share of each offloaded layer's weights an accelerator keeps while
 * it converts them into its own layout. Starting guess, as above.
 */
export const OFFLOAD_WEIGHT_OVERHEAD = 0.1;

/**
 * Which backend runs a load: no offloaded layers or a CPU-only device list is
 * the CPU; Hexagon (`HTP*`) is the NPU; any other device is a GPU. An empty
 * device list is the CPU on Android and auto (Metal) on iOS.
 */
export function memoryBackendFor(
  devices: string[] | undefined,
  nGpuLayers: number,
  os: string = Platform.OS,
): MemoryBackend {
  if (!(nGpuLayers > 0)) {
    return 'cpu';
  }
  if (!devices?.length) {
    return os === 'ios' ? 'gpu' : 'cpu';
  }
  if (devices.every(device => device.toUpperCase() === 'CPU')) {
    return 'cpu';
  }
  return devices.some(device => device.startsWith('HTP')) ? 'npu' : 'gpu';
}

export interface MemoryPlanInput {
  /** The model file's size: its weights. */
  weightsBytes: number;
  /** Parsed GGUF header; without a valid one the KV cache counts 0. */
  metadata?: GGUFMetadata;
  nCtx: number;
  nBatch?: number;
  nUbatch?: number;
  /** K cache type, and the V cache type when `kvTypeV` is not given. */
  kvType: string;
  kvTypeV?: string;
  /** A quantized V cache needs flash attention on; otherwise V stays f16. */
  flashAttn?: FlashAttnType;
  nGpuLayers: number;
  backend: MemoryBackend;
  useMmap: boolean;
  /** Locks weights into non-evictable RAM when true (`use_mlock`). */
  useMlock?: boolean;
  /** The CPU backend repacks weights into its own buffer (Android). */
  repack: boolean;
  mmprojBytes?: number;
  draftBytes?: number;
  embeddingBytes?: number;
  sttBytes?: number;
  ttsBytes?: number;
  /** The OS low-memory threshold; the live anon reserve is never under 600 MB. */
  lowMemThresholdBytes?: number;
  /**
   * Optional total-RAM reserve (OS + system UI headroom) used for the total
   * working-set check against `budgetBytes`, kept separate from the live
   * `lowMemThresholdBytes` reserve used against `availableBytes` so the 600 MB
   * floor is never subtracted twice.
   */
  workingSetReserveBytes?: number;
  /**
   * Live OS available memory in bytes. When provided, non-evictable anonymous
   * and accelerator allocations must fit inside `availableBytes` in addition
   * to the total working set fitting `budgetBytes`.
   */
  availableBytes?: number;
  /** True when Android reports `ActivityManager.MemoryInfo.lowMemory`. */
  lowMemory?: boolean;
  /** Memory the load may use (working-set budget), reserve included in the peak. */
  budgetBytes: number;
}

/**
 * One setting the planner changed so the load fits in memory without an OS kill.
 */
export type MemoryChange =
  | {field: 'ctx'; from: number; to: number}
  | {field: 'kvType'; from: string; to: string}
  | {field: 'nGpuLayers'; from: number; to: number}
  | {field: 'useMmap'; from: boolean; to: boolean}
  | {field: 'useMlock'; from: boolean; to: boolean}
  | {field: 'noExtraBufts'; from: boolean; to: boolean};

export type MemoryVerdict =
  | {kind: 'admit'; peakBytes: number}
  | {kind: 'downgrade'; peakBytes: number; changes: MemoryChange[]}
  | {kind: 'reject'; peakBytes: number; budgetBytes: number; reason: string};

interface PlanState {
  nCtx: number;
  kvType: string;
  kvTypeV: string;
  nGpuLayers: number;
  useMmap: boolean;
  useMlock: boolean;
  repack: boolean;
}

const layerCount = (input: MemoryPlanInput) =>
  input.metadata && isValidGGUFMetadata(input.metadata)
    ? input.metadata.n_layers
    : undefined;

function offloadedShare(input: MemoryPlanInput, nGpuLayers: number): number {
  if (input.backend === 'cpu' || !(nGpuLayers > 0)) {
    return 0;
  }
  const layers = layerCount(input);
  return layers === undefined ? 1 : Math.min(nGpuLayers, layers) / layers;
}

function planKvBytes(input: MemoryPlanInput, state: PlanState): number {
  const metadata = input.metadata;
  if (!metadata || !isValidGGUFMetadata(metadata)) {
    return 0;
  }
  const settings = {
    n_ctx: state.nCtx,
    n_batch: input.nBatch ?? 512,
    n_ubatch: input.nUbatch ?? 512,
  } as ContextInitParams;
  return (
    kvBytes(metadata, settings, state.kvType, state.kvTypeV) +
    recurrentStateBytes(metadata)
  );
}

function peakTerms(input: MemoryPlanInput, state: PlanState) {
  const share = offloadedShare(input, state.nGpuLayers);
  const tiedCopy =
    state.repack &&
    typeof input.metadata?.tied_embd_bytes === 'number' &&
    Number.isFinite(input.metadata.tied_embd_bytes) &&
    input.metadata.tied_embd_bytes > 0 &&
    input.metadata.tied_embd_bytes <= input.weightsBytes
      ? input.metadata.tied_embd_bytes
      : 0;
  return {
    weights: input.weightsBytes,
    kvCache: planKvBytes(input, state),
    // With mmap on, the pages the CPU backend reads to repack stay mapped
    // beside the repacked copy until load ends.
    mmapRepack:
      state.useMmap && state.repack ? input.weightsBytes * (1 - share) : 0,
    tiedCopy,
    offload: input.weightsBytes * share * OFFLOAD_WEIGHT_OVERHEAD,
    scratch:
      BACKEND_SCRATCH_BYTES.cpu +
      (share > 0 ? BACKEND_SCRATCH_BYTES[input.backend] : 0),
    mmproj: input.mmprojBytes ?? 0,
    draft: input.draftBytes ?? 0,
    embedding: input.embeddingBytes ?? 0,
    speech: (input.sttBytes ?? 0) + (input.ttsBytes ?? 0),
    reserve: Math.max(
      input.workingSetReserveBytes ?? input.lowMemThresholdBytes ?? 0,
      PLAN_RESERVE_FLOOR_BYTES,
    ),
  };
}

function anonPeakOf(input: MemoryPlanInput, state: PlanState): number {
  const terms = peakTerms(input, state);
  const share = offloadedShare(input, state.nGpuLayers);
  const anonReserve = Math.max(
    input.lowMemThresholdBytes ?? 0,
    PLAN_RESERVE_FLOOR_BYTES,
  );
  // Clean file-backed mmap (`useMmap && !repack && !useMlock`) leaves CPU
  // weights in kernel-evictable page cache instead of dirty anonymous RAM.
  // Offloaded GPU/NPU layers stay in accelerator buffers.
  const cpuWeightsCleanMmap = state.useMmap && !state.repack && !state.useMlock;
  const anonWeights = cpuWeightsCleanMmap
    ? terms.weights * share
    : terms.weights;
  return (
    anonWeights +
    terms.kvCache +
    terms.mmapRepack +
    terms.tiedCopy +
    terms.offload +
    terms.scratch +
    terms.mmproj +
    terms.draft +
    terms.embedding +
    terms.speech +
    anonReserve
  );
}

/**
 * Everything the load keeps resident while it runs: the anonymous peak plus
 * the memory-mapped weights the CPU reads on every token. A clean mapping is
 * evictable, but evicting it mid-reply only trades a kill for thrashing.
 */
function residentPeakOf(input: MemoryPlanInput, state: PlanState): number {
  const share = offloadedShare(input, state.nGpuLayers);
  const cpuWeightsCleanMmap = state.useMmap && !state.repack && !state.useMlock;
  return (
    anonPeakOf(input, state) +
    (cpuWeightsCleanMmap ? input.weightsBytes * (1 - share) : 0)
  );
}

/**
 * Weights a loaded model keeps in clean file-backed page cache: memory-mapped,
 * not repacked, not locked and not offloaded. The OS already counts these
 * pages as available memory, so releasing the model frees none of them.
 */
export function cleanMappedWeightBytes(
  input: Pick<
    MemoryPlanInput,
    | 'weightsBytes'
    | 'metadata'
    | 'nGpuLayers'
    | 'backend'
    | 'useMmap'
    | 'useMlock'
    | 'repack'
  >,
): number {
  if (!input.useMmap || input.repack || input.useMlock) {
    return 0;
  }
  const share = offloadedShare(input as MemoryPlanInput, input.nGpuLayers);
  return input.weightsBytes * (1 - share);
}

/** Live memory the phone can give the load: available now plus cached apps. */
const residentBudgetOf = (input: MemoryPlanInput): number | undefined =>
  input.availableBytes === undefined
    ? undefined
    : input.availableBytes + input.budgetBytes * BACKGROUND_EVICTABLE_SHARE;

function initialPlanState(input: MemoryPlanInput): PlanState {
  const layers = layerCount(input);
  return {
    nCtx: input.nCtx,
    kvType: input.kvType,
    kvTypeV: input.kvTypeV ?? input.kvType,
    // 99 means "every layer": count the real number so halving means something.
    nGpuLayers:
      layers !== undefined
        ? Math.min(input.nGpuLayers, layers)
        : input.nGpuLayers,
    useMmap: input.useMmap,
    useMlock: Boolean(input.useMlock),
    repack: input.repack,
  };
}

/** Free memory required at the requested settings, before any downgrade.
 * Both non-evictable allocations and the complete working set must fit. */
export function freeMemoryAtSettings(input: MemoryPlanInput): number {
  const state = initialPlanState(input);
  return Math.ceil(
    Math.max(
      anonPeakOf(input, state),
      residentPeakOf(input, state) -
        input.budgetBytes * BACKGROUND_EVICTABLE_SHARE,
    ),
  );
}

/** Each term of a load's peak resident memory as set, in bytes. */
export const planPeakTerms = (input: MemoryPlanInput) =>
  peakTerms(input, initialPlanState(input));

const peakOf = (input: MemoryPlanInput, state: PlanState) =>
  Object.values(peakTerms(input, state)).reduce((a, b) => a + b, 0);

const gb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

/**
 * Decide before a load whether it fits `budgetBytes` (and live `availableBytes`
 * when supplied): admit it as is, adjust settings so it fits cleanly
 * (disable mlock, switch to clean file-backed mmap with repack off when
 * anonymous allocations would exceed live available memory, halve context down
 * to 2048, use q8_0 KV cache on CPU, cut GPU layers), or reject with 1 clear
 * sentence explaining what to do.
 */
export function planLoad(input: MemoryPlanInput): MemoryVerdict {
  const start = initialPlanState(input);
  const state = {...start};
  const startPeak = peakOf(input, state);
  const startAnon = anonPeakOf(input, state);

  const stateFits = (candidate: PlanState) =>
    !input.lowMemory &&
    peakOf(input, candidate) <= input.budgetBytes &&
    (input.availableBytes === undefined ||
      (anonPeakOf(input, candidate) <= input.availableBytes &&
        residentPeakOf(input, candidate) <= residentBudgetOf(input)!));

  if (stateFits(state)) {
    return {kind: 'admit', peakBytes: startPeak};
  }

  if (input.lowMemory) {
    const budget = input.availableBytes ?? input.budgetBytes;
    return {
      kind: 'reject',
      peakBytes: startAnon,
      budgetBytes: budget,
      reason:
        'Memory is critically low right now — close other apps or choose a smaller model.',
    };
  }

  let peak = startPeak;
  let anonPeak = startAnon;
  const fits = () => stateFits(state);
  const tryStep = (next: Partial<PlanState>) => {
    const candidate = {...state, ...next};
    const candidatePeak = peakOf(input, candidate);
    const candidateAnon = anonPeakOf(input, candidate);
    const anonNeeded =
      input.availableBytes !== undefined && anonPeak > input.availableBytes;
    const improvesTotal = candidatePeak < peak;
    const improvesAnon = anonNeeded && candidateAnon < anonPeak;
    if (!improvesTotal && !improvesAnon) {
      return false;
    }
    Object.assign(state, candidate);
    peak = candidatePeak;
    anonPeak = candidateAnon;
    return true;
  };

  // 1. Never lock weights into non-evictable RAM when memory is tight.
  if (!fits() && state.useMlock) {
    state.useMlock = false;
    peak = peakOf(input, state);
    anonPeak = anonPeakOf(input, state);
  }

  // 2. When non-evictable anonymous RAM would exceed live available memory,
  // switch to clean file-backed mmap (`use_mmap: true`, `no_extra_bufts: true`)
  // before shrinking context or refusing the model.
  if (
    !fits() &&
    input.availableBytes !== undefined &&
    anonPeak > input.availableBytes &&
    (!state.useMmap || state.repack)
  ) {
    tryStep({useMmap: true, repack: false});
  }

  // 3. Shrink context down to 2048.
  while (!fits() && state.nCtx > PLAN_MIN_CTX) {
    if (!tryStep({nCtx: Math.max(PLAN_MIN_CTX, Math.floor(state.nCtx / 2))})) {
      break;
    }
  }

  // 4. Quantize CPU KV cache to q8_0.
  const tryCpuKv = () => {
    const onCpu = input.backend === 'cpu' || state.nGpuLayers === 0;
    if (!fits() && onCpu && state.kvType.toLowerCase() === CacheType.F16) {
      tryStep({
        kvType: CacheType.Q8_0,
        kvTypeV:
          input.flashAttn === 'on' &&
          state.kvTypeV.toLowerCase() === CacheType.F16
            ? CacheType.Q8_0
            : state.kvTypeV,
      });
    }
  };

  tryCpuKv();

  // 5. Cut GPU/NPU layers down to 0 so accelerator buffers only load if they fit.
  while (!fits() && input.backend !== 'cpu' && state.nGpuLayers > 0) {
    // Without GGUF layer metadata, any non-zero layer count assumes full
    // offload (share = 1), so step straight to 0 (CPU) to break the stall.
    const nextLayers =
      layerCount(input) === undefined ? 0 : Math.floor(state.nGpuLayers / 2);
    if (tryStep({nGpuLayers: nextLayers})) {
      continue;
    }
    if (
      state.useMmap &&
      state.repack &&
      tryStep({nGpuLayers: nextLayers, repack: false})
    ) {
      continue;
    }
    break;
  }

  // 6. Drop CPU weight repacking (`no_extra_bufts: true`) while keeping clean mmap.
  if (!fits() && state.repack) {
    tryStep({repack: false});
  }

  // If layer reduction moved execution onto the CPU, q8_0 KV cache is now safe.
  tryCpuKv();

  if (!fits()) {
    const failedAnon =
      input.availableBytes !== undefined && anonPeak > input.availableBytes;
    const residentPeak = residentPeakOf(input, state);
    const residentBudget = residentBudgetOf(input);
    const failedResident =
      !failedAnon &&
      residentBudget !== undefined &&
      residentPeak > residentBudget;
    // A resident miss is told as free memory needed against free memory now,
    // so the number shown as available is the one the phone reports.
    const failedPeak = failedAnon
      ? anonPeak
      : failedResident
        ? residentPeak - (residentBudget! - input.availableBytes!)
        : peak;
    const failedBudget =
      failedAnon || failedResident ? input.availableBytes! : input.budgetBytes;
    return {
      kind: 'reject',
      peakBytes: failedPeak,
      budgetBytes: failedBudget,
      reason:
        `Needs about ${gb(failedPeak)} of memory at context ${state.nCtx}, ` +
        `but only ${gb(failedBudget)} is available — close other apps or choose a smaller model.`,
    };
  }

  const giveBack = (next: Partial<PlanState>) => {
    const candidate = {...state, ...next};
    if (!stateFits(candidate)) {
      return false;
    }
    Object.assign(state, candidate);
    peak = peakOf(input, state);
    anonPeak = anonPeakOf(input, state);
    return true;
  };
  if (state.repack !== start.repack) {
    giveBack({repack: start.repack});
  }
  if (state.useMmap !== start.useMmap) {
    giveBack({useMmap: start.useMmap});
  }
  while (
    state.nGpuLayers < start.nGpuLayers &&
    giveBack({
      nGpuLayers: Math.min(start.nGpuLayers, state.nGpuLayers * 2 || 1),
    })
  ) {}
  if (state.kvType !== start.kvType) {
    giveBack({kvType: start.kvType, kvTypeV: start.kvTypeV});
  }
  while (
    state.nCtx < start.nCtx &&
    giveBack({nCtx: Math.min(start.nCtx, state.nCtx * 2)})
  ) {}

  const changes: MemoryChange[] = [];
  if (state.useMlock !== start.useMlock) {
    changes.push({field: 'useMlock', from: start.useMlock, to: state.useMlock});
  }
  if (state.nCtx !== start.nCtx) {
    changes.push({field: 'ctx', from: start.nCtx, to: state.nCtx});
  }
  if (state.kvType !== start.kvType) {
    changes.push({field: 'kvType', from: start.kvType, to: state.kvType});
  }
  if (state.nGpuLayers !== start.nGpuLayers) {
    changes.push({
      field: 'nGpuLayers',
      from: input.nGpuLayers,
      to: state.nGpuLayers,
    });
  }
  if (state.useMmap !== start.useMmap) {
    changes.push({field: 'useMmap', from: start.useMmap, to: state.useMmap});
  }
  if (state.repack !== start.repack) {
    changes.push({
      field: 'noExtraBufts',
      from: !start.repack,
      to: !state.repack,
    });
  }
  return {kind: 'downgrade', peakBytes: peak, changes};
}

/**
 * Init params with a downgrade's changes applied. A q8_0 KV type changes the
 * V cache too only when flash attention is on (llama.cpp refuses a quantized
 * V cache without it); a smaller context re-clamps the batch sizes.
 */
export function applyMemoryChanges<
  P extends {
    n_ctx?: number;
    n_batch?: number;
    n_ubatch?: number;
    cache_type_k?: string;
    cache_type_v?: string;
    flash_attn_type?: string;
    n_gpu_layers?: number;
    use_mmap?: boolean;
    use_mlock?: boolean;
    no_extra_bufts?: boolean;
  },
>(params: P, changes: MemoryChange[]): P {
  const next = {...params};
  for (const change of changes) {
    switch (change.field) {
      case 'ctx':
        next.n_ctx = change.to;
        if (next.n_batch !== undefined) {
          next.n_batch = Math.min(next.n_batch, change.to);
        }
        if (next.n_ubatch !== undefined) {
          next.n_ubatch = Math.min(
            next.n_ubatch,
            next.n_batch ?? change.to,
            change.to,
          );
        }
        break;
      case 'kvType':
        next.cache_type_k = change.to;
        if (
          next.flash_attn_type === 'on' &&
          (next.cache_type_v ?? CacheType.F16).toLowerCase() === CacheType.F16
        ) {
          next.cache_type_v = change.to;
        }
        break;
      case 'nGpuLayers':
        next.n_gpu_layers = change.to;
        break;
      case 'useMmap':
        next.use_mmap = change.to;
        break;
      case 'useMlock':
        next.use_mlock = change.to;
        break;
      case 'noExtraBufts':
        next.no_extra_bufts = change.to;
        break;
    }
  }
  return next;
}
