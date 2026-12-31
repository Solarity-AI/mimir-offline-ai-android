import type {DownloadMemory} from '../../hooks/useDownloadMemory';
import {modelStore} from '../../store';
import {evaluatePreDownloadFit} from '../../utils/preDownloadFit';
import {isUncensoredCandidate} from '../../utils/modelDescriptions';
import {
  DEFAULT_RECOMMENDED_TIER,
  isCatalogPair,
  isPairComplete,
  RECOMMENDED_DEFAULT_MODELS,
  toRecommendedDownloadPair,
  VERIFIED_MODELS,
  type RecommendedModelEntry,
} from '../../utils/recommendedModels';
import {
  ModelOrigin,
  type Model,
  type ModelFile,
  type HuggingFaceModel,
} from '../../utils/types';

export interface RecommendedDownloadItem {
  entry: RecommendedModelEntry;
  hfModel: HuggingFaceModel;
  modelFile: ModelFile;
}

export const recommendedModels: readonly RecommendedDownloadItem[] =
  RECOMMENDED_DEFAULT_MODELS.map(entry => ({
    entry,
    ...toRecommendedDownloadPair(entry),
  }));

export const defaultRecommended: RecommendedDownloadItem =
  recommendedModels.find(
    item => item.entry.tier === DEFAULT_RECOMMENDED_TIER,
  ) ?? recommendedModels[0];

export const matchesRecommended = (
  model: Pick<Model, 'id' | 'filename'>,
  item: RecommendedDownloadItem,
) => model.filename === item.modelFile.rfilename || model.id === item.entry.id;

export const findRecommended = (model: Pick<Model, 'id' | 'filename'>) =>
  recommendedModels.find(item => matchesRecommended(model, item));

export const isRecommended = (model: Pick<Model, 'id' | 'filename'>) =>
  Boolean(findRecommended(model));

export function isUncensoredModel(model: Model) {
  const digest = model.hash || model.hfModelFile?.lfs?.oid;
  if (
    isRecommended(model) ||
    (digest && isUncensoredCandidate(digest)) ||
    VERIFIED_MODELS.some(
      entry => entry.id === model.id || entry.sha256 === digest,
    )
  ) {
    return true;
  }
  return hasUncensoredMarker(
    [
      model.name,
      model.filename,
      model.repo,
      ...(model.ggufMetadata?.general_tags ?? []),
    ],
    model.hfModel,
  );
}

export function hasUncensoredMarker(
  names: (string | undefined)[],
  repo?: HuggingFaceModel,
) {
  const marker =
    /(?:^|[^a-z0-9])(?:uncensored|unfiltered|abliterated|abliteration|obliterated|heretic)(?:$|[^a-z0-9])/i;
  if (repo?.uncensoredModelCard) return true;
  const card = repo?.cardData;
  return [
    ...names,
    repo?.id,
    ...(repo?.tags ?? []),
    card?.model_name,
    card?.description,
    ...(Array.isArray(card?.tags) ? card.tags : []),
  ].some(value => typeof value === 'string' && marker.test(value));
}

/** The licence a hub repository names in its tags, such as `license:mit`. */
export const repoLicense = (repo?: Pick<HuggingFaceModel, 'tags'>) =>
  repo?.tags
    ?.find(tag => tag.startsWith('license:'))
    ?.slice('license:'.length)
    .trim() || undefined;

export const labelFor = (model: Model) =>
  findRecommended(model)?.entry.displayName ??
  model.name.replace(/\.gguf$/i, '');

export const ramLabel = (minRamGb: number) => `Needs ${minRamGb} GB RAM`;

export function onPhone() {
  // displayModels already applies GGUF classification, including split files.
  return modelStore.displayModels.filter(
    model => model.isDownloaded && model.origin !== ModelOrigin.REMOTE,
  );
}

/** A catalog model that still waits for its projector is on the phone, not ready. */
export const isReady = (model: Model) =>
  isPairComplete(model, modelStore.models);

export function fitFor(model: Model, memory?: DownloadMemory) {
  return evaluatePreDownloadFit(
    model.hfModelFile ?? {
      rfilename: model.filename,
      size: model.size,
      ggufMetadata: model.ggufMetadata,
    },
    model.hfModel ?? {siblings: []},
    {
      ...memory,
      contextInitParams: modelStore.contextInitParams,
      includeVisionProjector: isCatalogPair(model.hfModel, model.hfModelFile),
    },
  );
}

export function sizeLabel(bytes: number) {
  if (!bytes) {
    return 'Size unavailable';
  }
  return bytes < 1e9
    ? `${Math.max(1, Math.round(bytes / 1e6))} MB`
    : `${(bytes / 1e9).toFixed(2)} GB`;
}

export function fitLabel(kind: string) {
  if (kind === 'unknown') {
    return 'Fit unknown';
  }
  return kind === 'will_not_fit' ? 'Will not fit' : 'Fits';
}

export async function download(model: HuggingFaceModel, file: ModelFile) {
  modelStore.clearDownloadError();
  modelStore.clearModelLoadError();
  await modelStore.downloadHFModel(model, file, {
    enableVision: isCatalogPair(model, file),
  });
}

// The store records the engine diagnosis. Keep it available in Settings.
export async function activate(model: Model) {
  if (
    !isReady(model) ||
    model.origin === ModelOrigin.REMOTE ||
    modelStore.isGenerationBusy ||
    modelStore.isContextLoading ||
    modelStore.modelFolder.busy
  ) {
    return false;
  }
  modelStore.clearModelLoadError();
  try {
    await modelStore.selectModel(model);
    return modelStore.activeModelId === model.id && Boolean(modelStore.engine);
  } catch {
    return false;
  }
}
