import {models} from '../../e2e/fixtures/verified-candidates.json';
import en from '../locales/en.json';
import {candidateDetails} from './modelDescriptions';
import type {ModelCategory} from './modelKinds';
import {MAX_FILE_BYTES} from './modelStorage';
import type {
  RecommendedModelEntry,
  RecommendedModelTier,
  VerifiedModelEntry,
} from './recommendedModels';
import {VERIFIED_MODELS} from './verifiedModels';

export type LibraryEntry = (RecommendedModelEntry | VerifiedModelEntry) & {
  category: ModelCategory;
};

/** The fields of a catalog file row that the app reads. */
interface CatalogRow extends Pick<
  RecommendedModelEntry,
  | 'sha256'
  | 'quant'
  | 'kindsIn'
  | 'kindsOut'
  | 'thinking'
  | 'tools'
  | 'sampler'
  | 'projector'
  | 'revision'
  | 'testedOn'
  | 'license'
> {
  id: string;
  category: ModelCategory;
  star: boolean;
  excluded: boolean;
  hfModelId: string;
  filename: string;
  size: number;
}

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

// The JSON import widens every union to string. The test of the catalog file
// checks the values.
const rows = models as readonly CatalogRow[];

function libraryEntry(m: CatalogRow): LibraryEntry {
  const copy = candidateDetails(m.sha256, en.models.descriptions);
  if (!copy) throw new Error('Missing catalog description for ' + m.id);
  const fromFile = {
    category: m.category,
    kindsIn: m.kindsIn,
    kindsOut: m.kindsOut,
    thinking: m.thinking,
    tools: m.tools,
    sampler: m.sampler,
    projector: m.projector,
    revision: m.revision,
    testedOn: m.testedOn,
    license: m.license,
  };
  const tier = sizeTier(m.size);
  const proof = VERIFIED_MODELS.find(v => v.sha256 === m.sha256);
  if (proof) return {...proof, ...fromFile, license: proof.license};
  return {
    ...fromFile,
    tier,
    tierLabel: tier[0].toUpperCase() + tier.slice(1),
    id: m.hfModelId + '/' + m.filename,
    hfRepo: m.hfModelId,
    hfFilename: m.filename,
    author: m.hfModelId.split('/')[0],
    displayName: copy.displayName,
    description: copy.description,
    summary: copy.displayName + ' · ' + m.quant,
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
}

// Listing a pinned download is independent of publishing device test results.
export const LIBRARY_CATALOG: readonly LibraryEntry[] = rows
  .filter(m => m.star && !m.excluded)
  .map(libraryEntry);
