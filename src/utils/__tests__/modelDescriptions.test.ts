import {models} from '../../../e2e/fixtures/verified-candidates.json';
import en from '../../locales/en.json';
import {isUncensoredCandidate} from '../modelDescriptions';
import {
  candidateDetails,
  RECOMMENDED_DEFAULT_MODELS,
  VERIFIED_MODELS,
} from '../recommendedModels';

const listed = models.filter(m => m.star);
const picks = listed.filter(m => m.category === 'uncensored');
const defaults = RECOMMENDED_DEFAULT_MODELS;
const details = (file: (typeof picks)[number]) =>
  candidateDetails(file.sha256, en.models.descriptions)!;

function checkParagraph(description: string) {
  expect(description).toEqual(expect.any(String));
  expect(description).not.toMatch(/[\r\n]/);
  const words = description.trim().split(/\s+/).length;
  expect(words).toBeGreaterThanOrEqual(25);
  expect(words).toBeLessThanOrEqual(45);
  const sentences = description.split(/(?<=[.!?])\s+/);
  expect(sentences.length).toBeGreaterThanOrEqual(2);
  expect(sentences.length).toBeLessThanOrEqual(3);
  expect(description).toMatch(/[.!?]$/);
  return sentences[1];
}

function nearest<T>(item: T, list: readonly T[], size: (m: T) => number) {
  const gap = (m: T) => Math.abs(size(item) - size(m));
  return list.filter(m => m !== item).sort((a, b) => gap(a) - gap(b))[0];
}

it('gives every default a paragraph comparing its closest default by bytes', () => {
  expect(defaults).toHaveLength(3);
  for (const item of defaults) {
    expect(checkParagraph(item.description)).toContain(
      nearest(item, defaults, m => m.sizeBytes).displayName,
    );
    expect(item.cardUrl).toBe('https://huggingface.co/' + item.hfRepo);
  }
});

it('covers 30 pinned files with card sources and named nearest neighbors', () => {
  expect(picks).toHaveLength(30);
  for (const file of picks) {
    const item = details(file);
    expect(item.cardUrl).toBe('https://huggingface.co/' + file.hfModelId);
    expect(checkParagraph(item.description)).toContain(
      details(nearest(file, picks, m => m.size)).displayName,
    );
  }
  expect(candidateDetails('unknown', en.models.descriptions)).toBeUndefined();
});

// What a paragraph may say about its nearest neighbor, and when that is true.
const claims: [RegExp, (ratio: number) => boolean][] = [
  [
    /same (?:download )?(?:space|storage|size)|as much space|similarly sized|slightly|difference/,
    ratio => Math.abs(ratio - 1) < 0.05,
  ],
  [/a little (?:less|more|space)/, ratio => Math.abs(ratio - 1) < 0.15],
  [/\bmore (?:space|storage|room)\b/, ratio => ratio > 1],
  [/\bless (?:space|storage|room)\b/, ratio => ratio < 1],
];

it('compares the whole download, the projector included', () => {
  const bytes = (m: (typeof picks)[number]) =>
    m.size + (m.projector?.size ?? 0);
  const untrue = picks.filter(file => {
    const {description} = details(file);
    const ratio = bytes(file) / bytes(nearest(file, picks, m => m.size));
    const card = picks.filter(m => m.sizeClass === file.sizeClass);
    return (
      claims.some(([text, holds]) => text.test(description) && !holds(ratio)) ||
      (/smallest/.test(description) &&
        bytes(file) > Math.min(...card.map(bytes))) ||
      (file.projector && /download handles text alone/.test(description))
    );
  });
  expect(untrue.map(m => m.id)).toEqual([]);
});

it('describes every listed censored file from its own model page', () => {
  for (const file of listed.filter(m => m.category === 'censored')) {
    const item = details(file);
    expect(item.cardUrl).toBe('https://huggingface.co/' + file.hfModelId);
    expect(item.description).toMatch(/^\S.*[.!?]$/);
  }
});

it('knows an uncensored catalog file by its hash and no censored one', () => {
  expect(
    listed.filter(m => isUncensoredCandidate(m.sha256)).map(m => m.id),
  ).toEqual(picks.map(m => m.id));
  expect(isUncensoredCandidate('unknown')).toBe(false);
});

it('keeps all 33 paragraphs distinct, including the shared default file', () => {
  const texts = [...defaults, ...picks.map(details)].map(m =>
    m.description.trim().toLowerCase().replace(/\s+/g, ' '),
  );
  expect(new Set(texts).size).toBe(33);
  for (const item of VERIFIED_MODELS) {
    expect(item.description).toBe(
      candidateDetails(item.sha256, en.models.descriptions)?.description,
    );
    checkParagraph(item.description);
  }
});
