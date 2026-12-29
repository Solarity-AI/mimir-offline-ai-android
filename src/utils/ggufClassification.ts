/**
 * Authoritative GGUF file role classifier.
 *
 * Determines whether a GGUF file can chat standalone (`role === 'chat'`) or is
 * an add-on / helper (`projector`, `draft`, `helper`, `shard`) that must never
 * be offered as a standalone chat model.
 *
 * Signal priority:
 * 1. GGUF container metadata & tensor layout (content first). Once metadata
 *    answers, a filename or folder pattern never overrides it.
 * 2. Filename and folder conventions (`dflash`, `mmproj`, `imatrix`, `mtp-`,
 *    `assistant`, `MTP/`, `engram/`) ONLY when metadata has not answered yet.
 */

import {
  GGUFHeaderSummary,
  readLocalGGUFHeaderSummary,
  readRemoteGGUFHeaderSummary,
  ReadGGUFHeaderOptions,
} from './ggufHeader';
import {MMProjRegex} from './multimodalPatterns';
import type {GGUFFileRole, GGUFMetadata} from './types';

export interface GGUFClassification {
  role: GGUFFileRole;
  source: 'metadata' | 'filename';
  reason: string;
  isStandaloneChat: boolean;
}

export interface GGUFClassifiable {
  filename?: string;
  rfilename?: string;
  modelType?: string;
  ggufRole?: GGUFFileRole;
  ggufMetadata?: Partial<GGUFMetadata>;
}

const PROJECTOR_TYPES = new Set(['mmproj', 'projector']);
const HELPER_TYPES = new Set([
  'adapter',
  'lora',
  'controlvector',
  'imatrix',
  'vocab',
  'engram',
]);
const DRAFT_TYPES = new Set(['draft', 'speculative']);

const PROJECTOR_ARCHS = new Set(['clip', 'mmproj', 'projector']);
const HELPER_ARCHS = new Set([
  'engram',
  'imatrix',
  'adapter',
  'lora',
  'controlvector',
]);
const DRAFT_EXACT_ARCHS = new Set(['dflash', 'eagle', 'medusa', 'draft']);
const DRAFT_TAGS = new Set([
  'speculative-decoding',
  'dflash',
  'dflash2',
  'draft-model',
  'mtp-draft',
]);

// Matches secondary split shards like `model-00002-of-00002.gguf` (shard > 1).
const RE_SHARD_FILENAME = /-(\d{5})-of-(\d{5})\.gguf$/i;

const basenameOf = (filepath?: string): string =>
  (filepath ?? '').toLowerCase().split('/').pop() ?? '';

const folderSegmentsOf = (filepath?: string): string[] => {
  const parts = (filepath ?? '').toLowerCase().split('/').filter(Boolean);
  return parts.length > 1 ? parts.slice(0, -1) : [];
};

const isDraftArchitecture = (architecture?: string): boolean => {
  const arch = (architecture ?? '').trim().toLowerCase();
  if (!arch) {
    return false;
  }
  return (
    DRAFT_EXACT_ARCHS.has(arch) ||
    /^dflash[-_\d]/.test(arch) ||
    /[-_](assistant|mtp|draft|dflash|eagle|medusa)$/.test(arch)
  );
};

const hasDraftTag = (tags?: string[]): boolean =>
  Array.isArray(tags) &&
  tags.some(tag => DRAFT_TAGS.has(String(tag).trim().toLowerCase()));

/**
 * Primary signal: classify a GGUF file from its parsed container metadata.
 * Returns `undefined` when metadata is missing or cannot decide yet (e.g., an
 * MTP-capable header whose trunk tensors have not been inspected yet).
 */
export function classifyGGUFMetadata(
  meta?: Partial<GGUFMetadata>,
  filename?: string,
): GGUFClassification | undefined {
  if (!meta) {
    return undefined;
  }

  // 1. Secondary shard of a split GGUF model (split.no > 0).
  if (typeof meta.split_no === 'number' && meta.split_no > 0) {
    return {
      role: 'shard',
      source: 'metadata',
      reason: `Split GGUF part ${meta.split_no + 1}${meta.split_count ? ` of ${meta.split_count}` : ''} (not the first shard)`,
      isStandaloneChat: false,
    };
  }

  const generalType = meta.general_type?.trim().toLowerCase();
  const arch = meta.architecture?.trim().toLowerCase();

  // 2. Multimodal / image / audio projector (mmproj / clip).
  if (
    (generalType && PROJECTOR_TYPES.has(generalType)) ||
    (arch && (PROJECTOR_ARCHS.has(arch) || arch.startsWith('clip'))) ||
    meta.has_vision_encoder === true ||
    meta.has_audio_encoder === true ||
    Boolean(meta.projector_type)
  ) {
    return {
      role: 'projector',
      source: 'metadata',
      reason: `Image/multimodal projector (type=${generalType || 'clip'}, arch=${arch || 'clip'})`,
      isStandaloneChat: false,
    };
  }

  // 3. Non-chat helpers (adapters, LoRA, imatrix, engram, vocab).
  if (
    (generalType && HELPER_TYPES.has(generalType)) ||
    (arch && HELPER_ARCHS.has(arch)) ||
    Boolean(meta.adapter_type)
  ) {
    return {
      role: 'helper',
      source: 'metadata',
      reason: `Model helper artifact (type=${generalType || meta.adapter_type || arch})`,
      isStandaloneChat: false,
    };
  }

  // 4. Draft-only speculative helpers (dflash, eagle, medusa, *_assistant, *_mtp, target_layers).
  if (
    (generalType && DRAFT_TYPES.has(generalType)) ||
    isDraftArchitecture(arch) ||
    meta.has_target_layers === true ||
    hasDraftTag(meta.general_tags)
  ) {
    return {
      role: 'draft',
      source: 'metadata',
      reason: `Speculative draft helper (arch=${arch || generalType || 'draft'})`,
      isStandaloneChat: false,
    };
  }

  if (!arch) {
    return undefined;
  }

  // 5. MTP-carrying header: embedded MTP (has_trunk=true) chats standalone;
  //    MTP-only draft (has_trunk=false or n_layers <= nextn) cannot chat alone.
  const nextn = meta.nextn_predict_layers;
  if (nextn === undefined) {
    // Older metadata without nextn_predict_layers: leave `mtp-` files undecided
    // so a re-read can check the header.
    if (basenameOf(filename).startsWith('mtp-')) {
      return undefined;
    }
    return {
      role: 'chat',
      source: 'metadata',
      reason: `Standalone chat model (arch=${arch})`,
      isStandaloneChat: true,
    };
  }
  if (nextn <= 0) {
    return {
      role: 'chat',
      source: 'metadata',
      reason: `Standalone chat model (arch=${arch})`,
      isStandaloneChat: true,
    };
  }
  if (meta.n_layers !== undefined && meta.n_layers <= nextn) {
    return {
      role: 'draft',
      source: 'metadata',
      reason: `MTP-only draft (${meta.n_layers} layers <= ${nextn} nextn layers)`,
      isStandaloneChat: false,
    };
  }
  if (meta.has_trunk === undefined) {
    return undefined;
  }
  if (!meta.has_trunk) {
    return {
      role: 'draft',
      source: 'metadata',
      reason: `MTP-only draft without model trunk tensors (arch=${arch})`,
      isStandaloneChat: false,
    };
  }
  return {
    role: 'chat',
    source: 'metadata',
    reason: `Standalone chat model with embedded MTP (arch=${arch})`,
    isStandaloneChat: true,
  };
}

/**
 * Secondary signal: classify a GGUF path/filename ONLY when GGUF metadata has
 * not been read yet (or could not decide).
 */
export function classifyGGUFFilename(filepath?: string): GGUFClassification {
  const pathStr = filepath ?? '';
  const base = basenameOf(pathStr);
  const dirs = folderSegmentsOf(pathStr);

  // Secondary split shard (part 2..N of a split model)
  const shardMatch = RE_SHARD_FILENAME.exec(base);
  if (shardMatch && Number.parseInt(shardMatch[1], 10) > 1) {
    return {
      role: 'shard',
      source: 'filename',
      reason: `Split model shard ${Number.parseInt(shardMatch[1], 10)} of ${Number.parseInt(shardMatch[2], 10)}`,
      isStandaloneChat: false,
    };
  }

  // Image / multimodal projector
  if (
    MMProjRegex.test(pathStr) ||
    /(^|[-_.])mmproj([-_.]|$)/.test(base) ||
    dirs.includes('mmproj') ||
    dirs.includes('projector')
  ) {
    return {
      role: 'projector',
      source: 'filename',
      reason: 'Image projector filename pattern (mmproj)',
      isStandaloneChat: false,
    };
  }

  // Draft / speculative helpers by filename or exact helper folder (`MTP/`, `dflash/`, `draft/`)
  if (
    /(^|[-_.])dflash\d*([-_.]|$)/.test(base) ||
    base.startsWith('mtp-') ||
    /(^|[-_.])assistant([-_.]|$)/.test(base) ||
    dirs.includes('mtp') ||
    dirs.includes('dflash') ||
    dirs.includes('draft') ||
    dirs.includes('drafts')
  ) {
    return {
      role: 'draft',
      source: 'filename',
      reason: dirs.includes('mtp')
        ? 'Speculative draft helper in MTP folder'
        : 'Speculative draft filename pattern',
      isStandaloneChat: false,
    };
  }

  // Non-chat helper artifacts (`imatrix`, `engram`, `lora`, `adapter`)
  if (
    /(^|[-_.])imatrix([-_.]|$)/.test(base) ||
    /(^|[-_.])engram([-_.]|$)/.test(base) ||
    /(^|[-_.])(lora|adapter)([-_.]|$)/.test(base) ||
    dirs.includes('imatrix') ||
    dirs.includes('engram')
  ) {
    return {
      role: 'helper',
      source: 'filename',
      reason: 'Model helper filename or folder pattern',
      isStandaloneChat: false,
    };
  }

  return {
    role: 'chat',
    source: 'filename',
    reason: 'Standard GGUF model filename',
    isStandaloneChat: true,
  };
}

/** Convert a raw GGUFHeaderSummary into Partial<GGUFMetadata> for classification. */
export function headerSummaryToPartialMetadata(
  summary: GGUFHeaderSummary,
): Partial<GGUFMetadata> {
  const partial: Partial<GGUFMetadata> = {
    architecture: summary.architecture,
    general_type: summary.generalType,
    general_tags: summary.tags,
    has_vision_encoder: summary.hasVisionEncoder || undefined,
    has_audio_encoder: summary.hasAudioEncoder || undefined,
    projector_type: summary.projectorType,
    adapter_type: summary.adapterType,
    has_target_layers: summary.hasTargetLayers || undefined,
    split_no: summary.splitNo,
    split_count: summary.splitCount,
    n_layers: summary.blockCount,
    n_embd: summary.embeddingLength,
    n_head: summary.headCount,
    n_head_kv: summary.headCountKv,
    context_length: summary.contextLength,
    nextn_predict_layers: summary.nextnPredictLayers,
    has_trunk: summary.hasTrunkTensor,
  };
  const verdict = classifyGGUFMetadata(partial);
  if (verdict) {
    partial.ggufRole = verdict.role;
  }
  return partial;
}

/**
 * Extract classification-relevant fields from a `loadLlamaModelInfo` record
 * (even when the file is not an LLM, e.g. `mmproj` or secondary split shard).
 */
export function extractGGUFMetadataHintsFromInfo(
  info: Record<string, unknown>,
): Partial<GGUFMetadata> {
  const str = (key: string): string | undefined => {
    const v = info[key];
    return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
  };
  const num = (key: string): number | undefined => {
    const v = info[key];
    const n =
      typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
    return Number.isFinite(n) ? n : undefined;
  };
  const bool = (key: string): boolean | undefined => {
    const v = info[key];
    if (typeof v === 'boolean') {
      return v;
    }
    if (typeof v === 'string') {
      if (v.toLowerCase() === 'true' || v === '1') {
        return true;
      }
      if (v.toLowerCase() === 'false' || v === '0') {
        return false;
      }
    }
    return undefined;
  };

  let tags: string[] | undefined;
  const rawTags = info['general.tags'];
  if (Array.isArray(rawTags)) {
    tags = rawTags.map(String);
  } else if (typeof rawTags === 'string' && rawTags.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(rawTags);
      if (Array.isArray(parsed)) {
        tags = parsed.map(String);
      }
    } catch {
      tags = rawTags
        .slice(1, -1)
        .split(',')
        .map(s => s.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean);
    }
  }

  const arch = str('general.architecture');
  const hasTargetLayers = Object.keys(info).some(k =>
    k.endsWith('.target_layers'),
  );
  const nextn = arch ? num(`${arch}.nextn_predict_layers`) : undefined;

  return {
    architecture: arch,
    general_type: str('general.type'),
    general_tags: tags,
    has_vision_encoder: bool('clip.has_vision_encoder'),
    has_audio_encoder: bool('clip.has_audio_encoder'),
    projector_type: str('clip.projector_type'),
    adapter_type: str('adapter.type'),
    has_target_layers: hasTargetLayers || undefined,
    split_no: num('split.no'),
    split_count: num('split.count'),
    n_layers: arch ? num(`${arch}.block_count`) : undefined,
    nextn_predict_layers: nextn,
  };
}

/**
 * Authoritative classification of a model or ModelFile:
 * GGUF metadata FIRST, filename/folder patterns ONLY as a 2nd signal.
 */
export function classifyGGUFModel(item: GGUFClassifiable): GGUFClassification {
  const filename = item.filename ?? item.rfilename;

  // 1. Metadata first (strongest signal).
  const metaVerdict = classifyGGUFMetadata(item.ggufMetadata, filename);
  // A device rule can pair an ordinary language model as a draft. Its
  // architecture describes the file, while the pairing defines its role.
  const fileRole = metaVerdict?.role ?? item.ggufRole;
  if (item.modelType === 'draft' && (!fileRole || fileRole === 'chat')) {
    return {
      role: 'draft',
      source: 'metadata',
      reason: 'Paired draft model',
      isStandaloneChat: false,
    };
  }

  if (metaVerdict) {
    return metaVerdict;
  }

  // Persisted header-derived role (covers files whose LLM metadata failed to
  // parse, like mmproj or secondary split shards).
  if (item.ggufRole) {
    return {
      role: item.ggufRole,
      source: 'metadata',
      reason: `GGUF header role: ${item.ggufRole}`,
      isStandaloneChat: item.ggufRole === 'chat',
    };
  }

  // Explicit projection modelType set by repo pairing.
  if (item.modelType === 'projection') {
    return {
      role: 'projector',
      source: 'filename',
      reason: 'Image projection model',
      isStandaloneChat: false,
    };
  }

  // 2. Filename & folder patterns only when metadata has not answered.
  return classifyGGUFFilename(filename);
}

export const isStandaloneChatModel = (item: GGUFClassifiable): boolean =>
  classifyGGUFModel(item).isStandaloneChat;

export const isNonChatModel = (item: GGUFClassifiable): boolean =>
  !classifyGGUFModel(item).isStandaloneChat;

export const isHelperAddonRole = (role: GGUFFileRole): boolean =>
  role === 'projector' || role === 'draft' || role === 'helper';

export interface RemoteGGUFProbeResult {
  classification: GGUFClassification;
  metadata: Partial<GGUFMetadata>;
}

const remoteProbeCache = new Map<string, RemoteGGUFProbeResult>();
const REMOTE_PROBE_CACHE_MAX = 128;

/**
 * Probes a remote GGUF URL over HTTP Range requests to classify it by its actual
 * GGUF container metadata before the user downloads anything. Returns `null` on
 * network/parse errors (not cached, so retries succeed).
 */
export async function probeRemoteGGUFClassification(
  ggufUrl: string,
  options?: ReadGGUFHeaderOptions & {filename?: string},
): Promise<RemoteGGUFProbeResult | null> {
  const cached = remoteProbeCache.get(ggufUrl);
  if (cached) {
    return cached;
  }
  try {
    const summary = await readRemoteGGUFHeaderSummary(ggufUrl, options);
    const metadata = headerSummaryToPartialMetadata(summary);
    const classification =
      classifyGGUFMetadata(metadata, options?.filename) ??
      classifyGGUFFilename(options?.filename);
    const result: RemoteGGUFProbeResult = {classification, metadata};
    if (remoteProbeCache.size >= REMOTE_PROBE_CACHE_MAX) {
      remoteProbeCache.delete(remoteProbeCache.keys().next().value as string);
    }
    remoteProbeCache.set(ggufUrl, result);
    return result;
  } catch {
    return null;
  }
}

/**
 * Inspects a local GGUF file on disk by reading its binary header directly via
 * RNFS.read. Returns `null` if the file cannot be read or is not a valid GGUF.
 */
export async function inspectLocalGGUFFile(
  filePath: string,
  filename?: string,
): Promise<RemoteGGUFProbeResult | null> {
  try {
    const summary = await readLocalGGUFHeaderSummary(filePath);
    const metadata = headerSummaryToPartialMetadata(summary);
    const classification =
      classifyGGUFMetadata(metadata, filename ?? filePath) ??
      classifyGGUFFilename(filename ?? filePath);
    return {classification, metadata};
  } catch {
    return null;
  }
}

export function clearRemoteGGUFProbeCache(): void {
  remoteProbeCache.clear();
}
