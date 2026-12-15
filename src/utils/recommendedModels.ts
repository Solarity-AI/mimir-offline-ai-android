/**
 * Curated "Runs well on this phone" catalog for 12 GB Android devices.
 *
 * Every model in this list is a current standalone GGUF chat model with its
 * pinned Hugging Face LFS size and SHA-256, verified to load and generate
 * cleanly on arm64 Android via `llama.rn`.
 */

import {urls} from '../config';
import type {HuggingFaceModel, ModelFile} from './types';

/** 12 GB class phones report ~11.4–12.0 GB usable physical RAM (e.g. 11.65 GB on Galaxy S25 Ultra). */
export const RAM_12GB_THRESHOLD_BYTES = 10 * 1e9;

export interface RecommendedModelEntry {
  id: string;
  displayName: string;
  author: string;
  hfRepo: string;
  hfFilename: string;
  quant: string;
  sizeBytes: number;
  params: number;
  sha256: string;
  summary: string;
}

export const RECOMMENDED_12GB_MODELS: readonly RecommendedModelEntry[] = [
  {
    id: 'LiquidAI/LFM3-1.7B-GGUF/LFM3-1.7B-QAD-Q4_0.gguf',
    displayName: 'LFM3 1.7B',
    author: 'LiquidAI',
    hfRepo: 'LiquidAI/LFM3-1.7B-GGUF',
    hfFilename: 'LFM3-1.7B-QAD-Q4_0.gguf',
    quant: 'Q4_0',
    sizeBytes: 1_049_615_680,
    params: 1_728_801_600,
    sha256: '43a7d09a0e9cba91b63eb7052488b9564569bddfd65754d2e426465e572a7452',
    summary: 'Fast everyday chat',
  },
  {
    id: 'unsloth/Qwen3.5-4B-GGUF/Qwen3.5-4B-Q4_0.gguf',
    displayName: 'Qwen3.5 4B',
    author: 'unsloth',
    hfRepo: 'unsloth/Qwen3.5-4B-GGUF',
    hfFilename: 'Qwen3.5-4B-Q4_0.gguf',
    quant: 'Q4_0',
    sizeBytes: 2_583_221_408,
    params: 4_205_751_296,
    sha256: '298fcb5fe7a77ccc79745ae24751560c5ac56874caff4bb39b1f2055bd72b8bb',
    summary: 'Balanced chat and reasoning',
  },
  {
    id: 'unsloth/gemma-4-E2B-it-GGUF/gemma-4-E2B-it-Q4_0.gguf',
    displayName: 'Gemma 4 E2B',
    author: 'unsloth',
    hfRepo: 'unsloth/gemma-4-E2B-it-GGUF',
    hfFilename: 'gemma-4-E2B-it-Q4_0.gguf',
    quant: 'Q4_0',
    sizeBytes: 3_041_378_400,
    params: 4_647_450_147,
    sha256: '31d3a3c630d4e71a7416498c42660dd3805066948acaec76a47e1ffac7010132',
    summary: 'General assistant',
  },
];

export const is12GbClassDevice = (totalMemoryBytes?: number): boolean =>
  typeof totalMemoryBytes === 'number' &&
  Number.isFinite(totalMemoryBytes) &&
  totalMemoryBytes >= RAM_12GB_THRESHOLD_BYTES;

export const getRecommendedModelsForDevice = (
  totalMemoryBytes?: number,
): readonly RecommendedModelEntry[] =>
  is12GbClassDevice(totalMemoryBytes) ? RECOMMENDED_12GB_MODELS : [];

/**
 * Builds the `{hfModel, modelFile}` pair needed by `modelStore.downloadHFModel`
 * without requiring an extra Hugging Face API round-trip.
 */
export function toRecommendedDownloadPair(entry: RecommendedModelEntry): {
  hfModel: HuggingFaceModel;
  modelFile: ModelFile;
} {
  const modelFile: ModelFile = {
    rfilename: entry.hfFilename,
    size: entry.sizeBytes,
    url: urls.modelDownloadFile(entry.hfRepo, entry.hfFilename),
    lfs: {
      oid: entry.sha256,
      size: entry.sizeBytes,
      pointerSize: 135,
    },
    canFitInStorage: true,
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
    siblings: [modelFile],
  };

  return {hfModel, modelFile};
}
