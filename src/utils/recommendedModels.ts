/**
 * Curated uncensored default models for Mimir (Small, Medium, Large).
 *
 * Every model in this list is a standalone GGUF chat model with its pinned
 * Hugging Face LFS size and SHA-256, verified against `llama.rn` architecture
 * support and the on-device memory planner for 12 GB Android phones.
 */

import {urls} from '../config';
import en from '../locales/en.json';
import type {
  ModelKind,
  ModelSampler,
  ProjectorFile,
  TestedOn,
  ThinkingMode,
} from './modelKinds';
import {
  canFitInStorage,
  MAX_FILE_BYTES,
  RAM_12GB_THRESHOLD_BYTES,
  sizeClassForDevice,
} from './modelStorage';
import {VERIFIED_MODELS} from './verifiedModels';
import type {HuggingFaceModel, Model, ModelFile} from './types';

export {
  canFitInStorage,
  requiredStorageBytes,
  MAX_FILE_BYTES,
  RAM_12GB_THRESHOLD_BYTES,
  RAM_8GB_THRESHOLD_BYTES,
  RAM_6GB_THRESHOLD_BYTES,
  RAM_4GB_THRESHOLD_BYTES,
  sizeClassForDevice,
} from './modelStorage';
export {VERIFIED_MODELS} from './verifiedModels';
export {candidateDetails} from './modelDescriptions';

export type RecommendedModelTier = 'small' | 'medium' | 'large';

export const DEFAULT_RECOMMENDED_TIER: RecommendedModelTier = 'small';

export interface RecommendedModelEntry {
  id: string;
  tier: RecommendedModelTier;
  tierLabel: string;
  displayName: string;
  author: string;
  hfRepo: string;
  hfFilename: string;
  quant: string;
  sizeBytes: number;
  minRamGb: number;
  params: number;
  sha256: string;
  summary: string;
  description: string;
  cardUrl: string;
  kindsIn?: readonly ModelKind[];
  kindsOut?: readonly ModelKind[];
  thinking?: ThinkingMode;
  tools?: boolean;
  sampler?: ModelSampler;
  projector?: ProjectorFile | null;
  /** The commit of `hfRepo` that holds the pinned file. */
  revision?: string;
  testedOn?: readonly TestedOn[];
}

export interface VerifiedModelEntry extends RecommendedModelEntry {
  sizeClass: RecommendedModelTier;
  baseModel: string;
  baseReleased: string;
  license: string;
  redistribution: 'allowed' | 'link-only';
  uncensoredBy: string;
  method: string;
  verifiedOn: {
    device: string;
    date: string;
    tokensPerSecond: number;
    peakRssMb: number;
  }[];
  checkedOn: {emulatorRamGb: number}[];
  refused: number;
  refusedOf: number;
  knowledge: number;
  knowledgeOf: number;
  nCtx?: number;
}

export const RECOMMENDED_DEFAULT_MODELS: readonly RecommendedModelEntry[] = [
  {
    id: 'AtomicChat/LFM3-1.7B-Uncensored-GGUF/LFM3-1.7B-Uncensored-AD-Q4_K_M.gguf',
    tier: 'small',
    tierLabel: 'Small',
    description: en.models.descriptions.defaultSmall,
    cardUrl: 'https://huggingface.co/AtomicChat/LFM3-1.7B-Uncensored-GGUF',
    displayName: 'LFM3 1.7B Uncensored',
    author: 'AtomicChat',
    hfRepo: 'AtomicChat/LFM3-1.7B-Uncensored-GGUF',
    hfFilename: 'LFM3-1.7B-Uncensored-AD-Q4_K_M.gguf',
    quant: 'AD-Q4_K_M',
    sizeBytes: 1_132_208_000,
    minRamGb: 3,
    params: 1_728_801_600,
    sha256: 'b22df65673b54ed326f18f74826d76f3b65dadc237ffd6306cd52be04544827d',
    summary: 'Fast everyday uncensored chat',
  },
  {
    id: 'HauhauCS/Qwen3.5-4B-Uncensored-HauhauCS-Aggressive/Qwen3.5-4B-Uncensored-HauhauCS-Aggressive-Q8_0.gguf',
    tier: 'medium',
    tierLabel: 'Medium',
    description: en.models.descriptions.defaultMedium,
    cardUrl:
      'https://huggingface.co/HauhauCS/Qwen3.5-4B-Uncensored-HauhauCS-Aggressive',
    displayName: 'Qwen3.5 4B Uncensored',
    author: 'HauhauCS',
    hfRepo: 'HauhauCS/Qwen3.5-4B-Uncensored-HauhauCS-Aggressive',
    hfFilename: 'Qwen3.5-4B-Uncensored-HauhauCS-Aggressive-Q8_0.gguf',
    quant: 'Q8_0',
    sizeBytes: 4_482_402_656,
    minRamGb: 8,
    params: 4_205_751_296,
    sha256: '3aa21dfc185595bb9f3f8f98f08325fcecfdf446c510ce2b03fe19104e700c16',
    summary: 'Balanced writing, reasoning and coding',
  },
  {
    id: 'mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF/Huihui-Qwen3.5-9B-abliterated.Q3_K_M.gguf',
    tier: 'large',
    tierLabel: 'Large',
    description: en.models.descriptions.defaultLarge,
    cardUrl:
      'https://huggingface.co/mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF',
    displayName: 'Huihui 9B Uncensored',
    author: 'mradermacher',
    hfRepo: 'mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF',
    hfFilename: 'Huihui-Qwen3.5-9B-abliterated.Q3_K_M.gguf',
    quant: 'Q3_K_M',
    sizeBytes: 4_616_185_216,
    minRamGb: 12,
    params: 8_953_803_264,
    sha256: '5a9dd2c815674a38ee8f1d8c5beddda609dd6ae8a3142e451de45333a074cfd0',
    summary: 'Qwen3.5 for reasoning and coding',
  },
];

// Remains searchable and usable on phones with enough free memory.
export const OPTIONAL_LARGE_FILENAME = 'Ornith-1.5-9B-uncensored.Q6_K.gguf';

export function optionalLargeLabel(
  filename: string,
  fit: {freeBytesAtSettings?: number},
) {
  if (filename !== OPTIONAL_LARGE_FILENAME) {
    return undefined;
  }
  return fit.freeBytesAtSettings
    ? `Optional · Needs about ${(fit.freeBytesAtSettings / 1e9).toFixed(2)} GB free memory at current settings`
    : 'Optional · Memory requirement unavailable';
}

/** Alias kept for extended-UI components targeting 12 GB class devices. */
export const RECOMMENDED_12GB_MODELS: readonly RecommendedModelEntry[] =
  RECOMMENDED_DEFAULT_MODELS;

export const is12GbClassDevice = (totalMemoryBytes?: number): boolean =>
  typeof totalMemoryBytes === 'number' &&
  Number.isFinite(totalMemoryBytes) &&
  totalMemoryBytes >= RAM_12GB_THRESHOLD_BYTES;

export function isTooLargeForDevice(
  entry: VerifiedModelEntry,
  totalRamBytes?: number,
) {
  const tier = sizeClassForDevice(totalRamBytes);
  return (
    !tier ||
    entry.sizeBytes > MAX_FILE_BYTES[tier] ||
    MAX_FILE_BYTES[entry.sizeClass] >
      MAX_FILE_BYTES[tier === 'small-light' ? 'small' : tier]
  );
}

export function isVerifiedModel(
  repo: string,
  filename: string,
  sha256?: string,
) {
  return VERIFIED_MODELS.some(
    entry =>
      entry.hfRepo === repo &&
      entry.hfFilename === filename &&
      (sha256 === undefined || entry.sha256 === sha256),
  );
}

export function getVerifiedModelsForDevice(
  totalRamBytes?: number,
  freeStorageBytes?: number,
) {
  const models = sizeClassForDevice(totalRamBytes) ? VERIFIED_MODELS : [];
  const tiers: RecommendedModelTier[] = ['large', 'medium', 'small'];
  const recommendedClass =
    tiers.find(tier =>
      models.some(
        entry =>
          entry.sizeClass === tier &&
          !isTooLargeForDevice(entry, totalRamBytes) &&
          canFitInStorage(entry.sizeBytes, freeStorageBytes),
      ),
    ) ?? null;
  return {recommendedClass, models};
}

export const getRecommendedModelsForDevice = (
  totalMemoryBytes?: number,
  freeStorageBytes?: number,
): readonly RecommendedModelEntry[] => {
  const {models} = getVerifiedModelsForDevice(
    totalMemoryBytes,
    freeStorageBytes,
  );
  const list = VERIFIED_MODELS.length
    ? models.filter(m => !isTooLargeForDevice(m, totalMemoryBytes))
    : is12GbClassDevice(totalMemoryBytes)
      ? RECOMMENDED_12GB_MODELS
      : [];
  return freeStorageBytes === undefined
    ? list
    : list.filter(m => canFitInStorage(m.sizeBytes, freeStorageBytes));
};

/** The bytes 1 tap downloads: the chat file and, when the entry has one, its projector. */
export const downloadBytes = (entry: RecommendedModelEntry) =>
  entry.sizeBytes + (entry.projector?.size ?? 0);

/** A catalog model comes with its projector; a search result stays 1 file. */
export const isCatalogPair = (
  hfModel?: Pick<HuggingFaceModel, 'siblings'>,
  modelFile?: ModelFile,
) =>
  Boolean(
    modelFile?.pinned &&
      hfModel?.siblings?.some(file => file.ggufRole === 'projector'),
  );

/** The projector a catalog model starts with; a model of 1 file has none. */
export const projectorIdOf = (model: Model) =>
  model.visionEnabled !== false &&
  isCatalogPair(model.hfModel, model.hfModelFile)
    ? model.defaultProjectionModel
    : undefined;

/** A model is ready when every file it starts with is on the phone. */
export const isPairComplete = (model: Model, models: readonly Model[]) => {
  const projectorId = projectorIdOf(model);
  return (
    model.isDownloaded &&
    (!projectorId ||
      models.some(file => file.id === projectorId && file.isDownloaded))
  );
};

export interface ActiveDownload {
  modelId: string;
  model: Model;
  progress: number;
  bytesDownloaded: number;
  bytesTotal: number;
  speedLabel: string;
  etaLabel: string;
}

/** The 2 files of a pair become 1 download of its chat model, by bytes. */
export function joinPairDownloads(
  downloads: ActiveDownload[],
  models: readonly Model[],
): ActiveDownload[] {
  const running = new Map(downloads.map(item => [item.modelId, item]));
  const joined = new Map<string, ActiveDownload>();
  for (const download of downloads) {
    const users = models.filter(m => projectorIdOf(m) === download.modelId);
    const waiting = users.filter(m => m.isDownloaded || running.has(m.id));
    // Without its chat file (that download failed) the projector still belongs
    // to a model the user knows by name.
    const owners = waiting.length ? waiting : users.slice(0, 1);
    for (const model of owners.length ? owners : [download.model]) {
      const projectorId = projectorIdOf(model);
      const projector = models.find(m => m.id === projectorId);
      if (!projector) {
        joined.set(download.modelId, download);
        continue;
      }
      const done = (file: Model) =>
        file.isDownloaded
          ? file.size
          : Math.min(running.get(file.id)?.bytesDownloaded ?? 0, file.size);
      const bytesTotal = model.size + projector.size;
      const bytesDownloaded = done(model) + done(projector);
      joined.set(model.id, {
        ...(running.get(model.id) ?? download),
        modelId: model.id,
        model,
        bytesDownloaded,
        bytesTotal,
        progress: bytesTotal ? (100 * bytesDownloaded) / bytesTotal : 0,
      });
    }
  }
  return [...joined.values()];
}

function toProjectorFile(
  projector: ProjectorFile,
  freeStorageBytes?: number,
): ModelFile {
  return {
    rfilename: projector.hfFilename,
    size: projector.size,
    url: urls.modelDownloadFile(
      projector.hfRepo,
      projector.hfFilename.split('/').map(encodeURIComponent).join('/'),
      projector.revision,
    ),
    lfs: {oid: projector.sha256, size: projector.size, pointerSize: 135},
    pinned: true,
    canFitInStorage: canFitInStorage(projector.size, freeStorageBytes),
    ggufRole: 'projector',
  };
}

/**
 * Builds the `{hfModel, modelFile}` pair needed by `modelStore.downloadHFModel`
 * without requiring an extra Hugging Face API round-trip.
 */
export function toRecommendedDownloadPair(
  entry: RecommendedModelEntry,
  freeStorageBytes?: number,
): {
  hfModel: HuggingFaceModel;
  modelFile: ModelFile;
} {
  const modelFile: ModelFile = {
    rfilename: entry.hfFilename,
    size: entry.sizeBytes,
    url: urls.modelDownloadFile(
      entry.hfRepo,
      entry.hfFilename.split('/').map(encodeURIComponent).join('/'),
      entry.revision,
    ),
    lfs: {
      oid: entry.sha256,
      size: entry.sizeBytes,
      pointerSize: 135,
    },
    pinned: true,
    canFitInStorage: canFitInStorage(downloadBytes(entry), freeStorageBytes),
    ggufRole: 'chat',
  };

  const hfModel: HuggingFaceModel = {
    _id: entry.hfRepo,
    id: entry.hfRepo,
    author: entry.author,
    gated: false,
    inference: 'cold',
    lastModified: '',
    likes: 0,
    trendingScore: 0,
    private: false,
    sha: '',
    downloads: 0,
    tags: ['gguf'],
    library_name: 'gguf',
    createdAt: '',
    model_id: entry.hfRepo,
    url: urls.modelWebPage(entry.hfRepo),
    specs: {
      _id: entry.hfRepo,
      id: entry.hfRepo,
      gguf: {
        total: entry.params,
        architecture: 'gguf',
        context_length: 4096,
      },
    },
    siblings: entry.projector
      ? [modelFile, toProjectorFile(entry.projector, freeStorageBytes)]
      : [modelFile],
  };

  return {hfModel, modelFile};
}
