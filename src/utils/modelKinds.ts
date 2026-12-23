import type {RecommendedModelTier} from './recommendedModels';

/** What a model takes in, in the order the app shows it. */
export const MODEL_KINDS = ['text', 'image', 'audio', 'video'] as const;
export type ModelKind = (typeof MODEL_KINDS)[number];

/** A seat on a card. "omni" takes image and audio, with or without video. */
export const KIND_CLASSES = ['text', 'image', 'audio', 'omni'] as const;
export type KindClass = (typeof KIND_CLASSES)[number];

/** none = never thinks, switch = can be turned off, always = cannot. */
export type ThinkingMode = 'none' | 'switch' | 'always';
export type ModelBadge = ModelKind | 'thinking' | 'tools';
export type ModelCategory = 'uncensored' | 'censored';

/** The extra file a model needs to read images, audio or video. */
export interface ProjectorFile {
  hfRepo: string;
  hfFilename: string;
  size: number;
  sha256: string;
  revision: string;
}

export interface ModelSampler {
  temperature: number;
  top_p?: number;
  top_k?: number;
  min_p?: number;
  repeat_penalty?: number;
  presence_penalty?: number;
  /** The page the numbers came from, or "default". */
  source: string;
}

export interface TestedOn {
  device: string;
  date: string;
  tokensPerSecond: number;
}

export interface KindFields {
  kindsIn?: readonly string[];
  kindsOut?: readonly string[];
  thinking?: string;
  tools?: boolean;
  sampler?: object | null;
  projector?: object | null;
  revision?: string;
}

type Seats = Record<KindClass, number>;
export type SeatMap = Record<
  ModelCategory,
  Record<RecommendedModelTier, Seats>
>;

export interface SeatEntry extends Pick<KindFields, 'kindsIn'> {
  category: string;
  tier: string;
}

export interface SeatGap {
  category: ModelCategory;
  tier: RecommendedModelTier;
  kind: KindClass;
  open: number;
}

/** The approved number of listed models per category and kind. */
export const APPROVED_TOTALS: Record<ModelCategory, Seats> = {
  censored: {text: 14, image: 9, audio: 2, omni: 5},
  uncensored: {text: 19, image: 9, audio: 0, omni: 2},
};

/** Known kinds in display order. An entry without the field takes text only. */
export function kindsOf({kindsIn}: Pick<KindFields, 'kindsIn'>): ModelKind[] {
  const known = MODEL_KINDS.filter(kind => kindsIn?.includes(kind));
  return known.length ? known : ['text'];
}

export function kindClass(entry: Pick<KindFields, 'kindsIn'>): KindClass {
  const kinds = kindsOf(entry);
  if (kinds.includes('audio')) {
    return kinds.includes('image') ? 'omni' : 'audio';
  }
  return kinds.includes('image') ? 'image' : 'text';
}

export function badgesFor(
  entry: Pick<KindFields, 'kindsIn' | 'thinking' | 'tools'>,
): ModelBadge[] {
  const badges: ModelBadge[] = kindsOf(entry);
  if (entry.thinking === 'switch' || entry.thinking === 'always') {
    badges.push('thinking');
  }
  if (entry.tools) {
    badges.push('tools');
  }
  return badges;
}

const count = (entries: readonly SeatEntry[], kind: KindClass) =>
  entries.filter(entry => kindClass(entry) === kind).length;

/** Listed models per category and kind. Compare with APPROVED_TOTALS. */
export function spreadOf(
  entries: readonly SeatEntry[],
): Record<ModelCategory, Seats> {
  const seats = (category: ModelCategory): Seats => {
    const own = entries.filter(entry => entry.category === category);
    return {
      text: count(own, 'text'),
      image: count(own, 'image'),
      audio: count(own, 'audio'),
      omni: count(own, 'omni'),
    };
  };
  return {censored: seats('censored'), uncensored: seats('uncensored')};
}

/** Seats without a listed model. Empty when every card is full. */
export function seatGaps(
  entries: readonly SeatEntry[],
  seatMap: SeatMap,
): SeatGap[] {
  const gaps: SeatGap[] = [];
  for (const category of ['uncensored', 'censored'] as const) {
    for (const tier of ['small', 'medium', 'large'] as const) {
      const own = entries.filter(
        entry => entry.category === category && entry.tier === tier,
      );
      for (const kind of KIND_CLASSES) {
        const open = seatMap[category][tier][kind] - count(own, kind);
        if (open > 0) {
          gaps.push({category, tier, kind, open});
        }
      }
    }
  }
  return gaps;
}

const REPO = /^[\w.-]+\/[\w.-]+$/;
const FILE = /^(?:[\w.-]+\/)*[\w. -]+\.gguf$/;
const SHA256 = /^[0-9a-f]{64}$/;
const REVISION = /^[0-9a-f]{40}$/;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isNumber = (value: unknown, min: number, max = Infinity) =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= min &&
  value <= max;

const isFile = (value: unknown) =>
  typeof value === 'string' &&
  FILE.test(value) &&
  !value.split('/').includes('..');

function samplerProblems(sampler: unknown): string[] {
  if (!isObject(sampler)) {
    return ['sampler'];
  }
  const {
    temperature,
    top_p,
    top_k,
    min_p,
    repeat_penalty,
    presence_penalty,
    source,
    ...rest
  } = sampler;
  const optional = (value: unknown, min: number, max?: number) =>
    value === undefined || isNumber(value, min, max);
  const checks: [string, boolean][] = [
    ['temperature', isNumber(temperature, 0, 2)],
    ['top_p', optional(top_p, 0, 1)],
    ['top_k', optional(top_k, 0) && Number.isInteger(top_k ?? 0)],
    ['min_p', optional(min_p, 0, 1)],
    ['repeat_penalty', optional(repeat_penalty, 0, 2)],
    ['presence_penalty', optional(presence_penalty, 0, 2)],
    [
      'source',
      source === 'default' ||
        (typeof source === 'string' && /^https:\/\/\S+$/.test(source)),
    ],
  ];
  return [
    ...checks.filter(([, valid]) => !valid).map(([name]) => `sampler.${name}`),
    ...Object.keys(rest).map(name => `sampler.${name}`),
  ];
}

function projectorProblems(projector: unknown): string[] {
  if (!isObject(projector)) {
    return ['projector'];
  }
  const {hfRepo, hfFilename, size, sha256, revision, ...rest} = projector;
  const checks: [string, boolean][] = [
    ['hfRepo', typeof hfRepo === 'string' && REPO.test(hfRepo)],
    ['hfFilename', isFile(hfFilename)],
    ['size', Number.isSafeInteger(size) && Number(size) > 0],
    ['sha256', typeof sha256 === 'string' && SHA256.test(sha256)],
    ['revision', typeof revision === 'string' && REVISION.test(revision)],
  ];
  return [
    ...checks
      .filter(([, valid]) => !valid)
      .map(([name]) => `projector.${name}`),
    ...Object.keys(rest).map(name => `projector.${name}`),
  ];
}

/**
 * The names of the kind fields that break a rule. `kindsIn`, `kindsOut` and
 * `projector` are always checked, the other fields when the entry has them.
 */
export function kindFieldProblems(entry: KindFields): string[] {
  const {kindsIn, kindsOut, thinking, tools, sampler, projector, revision} =
    entry;
  const problems: string[] = [];
  if (
    !kindsIn?.includes('text') ||
    new Set(kindsIn).size !== kindsIn.length ||
    kindsIn.some(kind => !(MODEL_KINDS as readonly string[]).includes(kind))
  ) {
    problems.push('kindsIn');
  }
  if (kindsOut?.length !== 1 || kindsOut[0] !== 'text') {
    problems.push('kindsOut');
  }
  if (projector === null) {
    // Text needs no projector, every other kind does.
    if (kindsIn?.some(kind => kind !== 'text')) {
      problems.push('projector');
    }
  } else {
    problems.push(...projectorProblems(projector));
    if (isObject(projector) && kindsOf(entry).length === 1) {
      problems.push('projector');
    }
  }
  if (
    thinking !== undefined &&
    !['none', 'switch', 'always'].includes(thinking)
  ) {
    problems.push('thinking');
  }
  if (tools !== undefined && typeof tools !== 'boolean') {
    problems.push('tools');
  }
  if (sampler !== undefined) {
    problems.push(...samplerProblems(sampler));
  }
  if (revision !== undefined && !REVISION.test(revision)) {
    problems.push('revision');
  }
  return problems;
}
