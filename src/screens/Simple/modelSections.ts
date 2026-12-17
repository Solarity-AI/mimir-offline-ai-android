import type {RecommendedModelTier} from '../../utils/recommendedModels';

const tiers = ['phone', 'small', 'medium', 'large'] as const;
export type Section = 'phone' | RecommendedModelTier;

type Sortable = {
  tier: string;
  name: string;
  bytes: number;
  tooLarge?: boolean;
  loaded?: boolean;
};

export const compareModels = (a: Sortable, b: Sortable) =>
  Number(!!b.loaded) - Number(!!a.loaded) ||
  Number(!!a.tooLarge) - Number(!!b.tooLarge) ||
  a.bytes - b.bytes ||
  a.name.localeCompare(b.name);

export function orderedSections<T extends Sortable>(models: readonly T[]) {
  return tiers.map(tier => ({
    tier,
    rows: models.filter(row => row.tier === tier).sort(compareModels),
  }));
}
