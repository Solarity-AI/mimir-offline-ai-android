import {models} from '../../e2e/fixtures/verified-candidates.json';
import en from '../locales/en.json';
import {candidateDetails} from './modelDescriptions';
import {MAX_FILE_BYTES} from './modelStorage';
import type {
  RecommendedModelEntry,
  RecommendedModelTier,
  VerifiedModelEntry,
} from './recommendedModels';
import {VERIFIED_MODELS} from './verifiedModels';

export type LibraryEntry = (RecommendedModelEntry | VerifiedModelEntry) & {
  category: 'uncensored' | 'censored';
};

// Storage bands are fixed. Free memory affects the fit warning, never the group.
export function sizeTier(bytes: number): RecommendedModelTier {
  if (bytes <= MAX_FILE_BYTES.small) return 'small';
  return bytes <= MAX_FILE_BYTES.medium ? 'medium' : 'large';
}

/**
 * Catalog entries that miss the 6 cards on the Models page (2 categories x 3
 * sizes): no known category, no file size, or a size group that does not match
 * the file size. Must stay empty for LIBRARY_CATALOG.
 */
export function entriesOutsideCards(
  entries: readonly Partial<LibraryEntry>[],
): readonly Partial<LibraryEntry>[] {
  return entries.filter(
    ({category, tier, sizeBytes}) =>
      (category !== 'uncensored' && category !== 'censored') ||
      !sizeBytes ||
      sizeBytes < 0 ||
      tier !== sizeTier(sizeBytes),
  );
}

const standard = [
  {
    scale: '1.5',
    size: 1_117_320_736,
    quant: 'Q4_K_M',
    sha256: '6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e',
    description:
      'The smallest Qwen2.5 choice here. Try it for short questions and rewrites when space is limited.',
  },
  {
    scale: '3',
    size: 2_104_932_768,
    quant: 'Q4_K_M',
    sha256: '626b4a6678b86442240e33df819e00132d3ba7dddfe1cdc4fbb18e0a9615c62d',
    description:
      'A middle option for drafting and summarizing. It needs less storage than Qwen2.5 7B.',
  },
  {
    scale: '7',
    size: 3_808_391_072,
    quant: 'Q3_K_M',
    sha256: 'a96b16179dc6cc9afdf0cf7a96a80c199cbd00b9be207c3465be21cb721cca5e',
    description:
      'The largest Qwen2.5 choice here. This more compressed version fits in 1 file for offline chat.',
  },
];

// Listing a pinned download is independent of publishing device test results.
export const LIBRARY_CATALOG: readonly LibraryEntry[] = [
  ...models
    .filter(m => m.star && !m.excluded)
    .map(m => {
      const copy = candidateDetails(m.sha256, en.models.descriptions);
      if (!copy) throw new Error('Missing catalog description for ' + m.id);
      return {...m, ...copy, category: 'uncensored' as const};
    }),
  ...standard.map(m => ({
    ...m,
    category: 'censored' as const,
    displayName: 'Qwen2.5 ' + m.scale + 'B Instruct',
    hfModelId: 'Qwen/Qwen2.5-' + m.scale + 'B-Instruct-GGUF',
    filename:
      'qwen2.5-' + m.scale + 'b-instruct-' + m.quant.toLowerCase() + '.gguf',
  })),
].map(m => {
  const tier = sizeTier(m.size);
  const proof = VERIFIED_MODELS.find(v => v.sha256 === m.sha256);
  if (proof) return {...proof, category: m.category};
  return {
    category: m.category,
    tier,
    tierLabel: tier[0].toUpperCase() + tier.slice(1),
    id: m.hfModelId + '/' + m.filename,
    hfRepo: m.hfModelId,
    hfFilename: m.filename,
    author: m.hfModelId.split('/')[0],
    displayName: m.displayName,
    description: m.description,
    summary: m.displayName + ' · ' + m.quant,
    cardUrl: 'https://huggingface.co/' + m.hfModelId,
    sizeBytes: m.size,
    sha256: m.sha256,
    quant: m.quant,
    minRamGb: {
      small: m.size <= MAX_FILE_BYTES['small-light'] ? 4 : 6,
      medium: 8,
      large: 12,
    }[tier],
    params: 0, // Use the download planner's weight-based estimate.
  };
});
