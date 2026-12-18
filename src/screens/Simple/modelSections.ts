import type {LibraryEntry} from '../../utils/libraryCatalog';

const categories = ['uncensored', 'censored'] as const;
const tiers = ['small', 'medium', 'large'] as const;

type Sortable = {
  category: LibraryEntry['category'];
  tier: string;
  name: string;
  bytes: number;
  tooLarge?: boolean;
  loaded?: boolean;
};

const compareModels = (a: Sortable, b: Sortable) =>
  Number(!!b.loaded) - Number(!!a.loaded) ||
  Number(!!a.tooLarge) - Number(!!b.tooLarge) ||
  a.bytes - b.bytes ||
  a.name.localeCompare(b.name);

export function orderedSections<T extends Sortable>(models: readonly T[]) {
  return categories.map(category => ({
    category,
    sections: tiers.map(tier => ({
      tier,
      rows: models
        .filter(row => row.category === category && row.tier === tier)
        .sort(compareModels),
    })),
  }));
}
