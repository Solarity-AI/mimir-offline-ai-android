import {modelStore} from '../../store';
import {evaluatePreDownloadFit} from '../../utils/preDownloadFit';
import {toRecommendedDownloadPair} from '../../utils/recommendedModels';
import {
  ModelOrigin,
  type Model,
  type ModelFile,
  type HuggingFaceModel,
} from '../../utils/types';

export const gemma = toRecommendedDownloadPair({
  id: 'lmstudio-community/gemma-3-1b-it-GGUF/gemma-3-1b-it-Q4_K_M.gguf',
  displayName: 'Gemma 3 1B',
  author: 'lmstudio-community',
  hfRepo: 'lmstudio-community/gemma-3-1b-it-GGUF',
  hfFilename: 'gemma-3-1b-it-Q4_K_M.gguf',
  quant: 'Q4_K_M',
  sizeBytes: 806_058_240,
  params: 999_885_952,
  sha256: '8d78d9d059a7605c401c105e169e0b08e9f0edc603ceb842f1c4bbb834296d17',
  summary: 'Offline chat',
});

export const isGemma = (model: Model) =>
  model.filename === gemma.modelFile.rfilename;

export const labelFor = (model: Model) =>
  isGemma(model) ? 'Gemma 3 1B' : model.name.replace(/\.gguf$/i, '');

export function onPhone() {
  // displayModels already applies GGUF classification, including split files.
  return modelStore.displayModels.filter(
    model => model.isDownloaded && model.origin !== ModelOrigin.REMOTE,
  );
}

export function fitFor(model: Model, memory?: number) {
  return evaluatePreDownloadFit(
    model.hfModelFile ?? {rfilename: model.filename, size: model.size},
    model.hfModel ?? {siblings: []},
    {
      deviceMemoryBytes: memory,
      contextInitParams: modelStore.contextInitParams,
      includeVisionProjector: false,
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
  await modelStore.downloadHFModel(model, file, {enableVision: false});
}

// The store records the engine diagnosis. Keep it available in Settings.
export async function activate(model: Model) {
  if (
    !model.isDownloaded ||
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
