import type {LibraryEntry} from '../../utils/libraryCatalog';
import {MODEL_KINDS, type ModelKind} from '../../utils/modelKinds';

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

/**
 * Reads the filter from the page's `kinds` parameter ("image,audio"). Names it
 * does not know are left out, and "text" (Text only) gives way to other kinds.
 */
export function readKinds(param: unknown): ModelKind[] {
  const names = String(param ?? '').split(',');
  const kinds = MODEL_KINDS.filter(kind => names.includes(kind));
  return kinds.length > 1 ? kinds.filter(kind => kind !== 'text') : kinds;
}

/** The filter after a tap. "Text only" and the other kinds replace each other. */
export function toggleKind(
  chosen: readonly ModelKind[],
  kind: ModelKind,
): ModelKind[] {
  if (chosen.includes(kind)) return chosen.filter(other => other !== kind);
  return kind === 'text' ? ['text'] : readKinds([...chosen, kind].join(','));
}

/** No choice takes every model, several choices take models with all of them. */
export function matchesKinds(
  kinds: readonly ModelKind[],
  chosen: readonly ModelKind[],
) {
  return chosen.includes('text')
    ? kinds.every(kind => kind === 'text')
    : chosen.every(kind => kinds.includes(kind));
}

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
