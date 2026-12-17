import {models} from '../../../e2e/fixtures/verified-candidates.json';
import en from '../../locales/en.json';
import {
  candidateDetails,
  RECOMMENDED_DEFAULT_MODELS,
  VERIFIED_MODELS,
} from '../recommendedModels';

const picks = models.filter(m => m.star);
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
