import {models} from '../../../e2e/fixtures/verified-candidates.json';
import {MMProjRegex} from '../../../src/utils/multimodalPatterns';
import copy from '../../../src/locales/en.json';
import {candidateDetails} from '../../../src/utils/modelDescriptions';
import {
  KIND_CLASSES,
  kindClass,
  kindFieldProblems,
} from '../../../src/utils/modelKinds';

it('does not infer verification from a memory class', () => {
  expect(copy.models.recommended.subtitle).toBe(
    '3 uncensored defaults for 12 GB phones',
  );
});

describe('verified model candidates', () => {
  it.each([
    ['small', 1.3e9, 16],
    ['medium', 3.5e9, 18],
    ['large', 5.9e9, 18],
  ] as const)(
    'keeps the ranked %s pool within its budget',
    (tier, max, last) => {
      const pool = models.filter(
        m => m.category === 'uncensored' && m.sizeClass === tier,
      );
      expect(pool).toHaveLength(20);
      pool.forEach((m, i) => {
        expect(m.id).toBe(`${tier}-${String(i + 1).padStart(2, '0')}`);
        expect(m.rank).toBe(i + 1);
        expect(m.star).toBe(i < 10);
        expect(m.excluded).toBe(i >= last);
        if (!m.excluded) {
          expect(m.size).toBeLessThanOrEqual(max);
          expect(m.additionalFiles).toBeUndefined();
        }
      });
    },
  );

  it.each([
    ['small', 1.3e9],
    ['medium', 3.5e9],
    ['large', 5.9e9],
  ] as const)(
    'keeps the ranked censored %s entries within their budget',
    (tier, max) => {
      const pool = models.filter(
        m => m.category === 'censored' && m.sizeClass === tier,
      );
      const order = pool.map((_, i) => i + 1);
      expect(pool.length).toBeGreaterThan(0);
      expect(pool.map(m => m.id)).toEqual(
        order.map(n => `c-${tier}-${String(n).padStart(2, '0')}`),
      );
      expect(pool.map(m => m.rank).sort((a, b) => a - b)).toEqual(order);
      for (const m of pool) {
        expect(m.size).toBeLessThanOrEqual(max);
        expect(m.additionalFiles).toBeUndefined();
      }
    },
  );

  it('pins every distinct file, including both parts of the excluded split model', () => {
    const paths = new Set<string>();
    const hashes = new Set<string>();
    expect(models.length).toBeGreaterThanOrEqual(63);
    for (const m of models) {
      expect(m.hfModelId).toMatch(/^[\w.-]+\/[\w.-]+$/);
      for (const file of [m, ...(m.additionalFiles ?? [])]) {
        expect(file.filename).toMatch(/^(?:[\w.-]+\/)*[\w. -]+\.gguf$/);
        expect(file.filename.split('/')).not.toContain('..');
        expect(Number.isSafeInteger(file.size)).toBe(true);
        expect(file.size).toBeGreaterThan(0);
        expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
        paths.add(`${m.hfModelId}/${file.filename}`);
        hashes.add(file.sha256);
      }
    }
    // 1 file per entry, plus the 2nd part of the split model.
    expect(paths.size).toBe(models.length + 1);
    expect(hashes.size).toBe(models.length + 1);
  });

  it('pins the projector of every model that takes more than text', () => {
    const chatFiles = new Set(models.map(m => m.sha256));
    const pins = new Map<string, string>();
    for (const {id, star, kindsIn, projector} of models) {
      expect([id, Boolean(projector)]).toEqual([id, kindsIn.length > 1]);
      if (projector) {
        const {hfRepo, hfFilename, size, sha256, revision} = projector;
        const file = `${hfRepo}/${hfFilename}`;
        const pin = [size, sha256, revision].join(' ');
        // 1 projector may serve more than 1 entry, always with the same pin.
        expect(pins.get(file) ?? pin).toBe(pin);
        pins.set(file, pin);
        expect(chatFiles.has(sha256)).toBe(false);
        if (star) {
          // The app pairs the 2 files of a download by the projector's name.
          expect(hfFilename).toMatch(MMProjRegex);
        }
      }
    }
    expect(pins.size).toBeGreaterThanOrEqual(11);
    expect(new Set(pins.values()).size).toBe(pins.size);
  });

  it('gives every entry a category and valid kind fields', () => {
    // isUncensoredCandidate reads the category from the id.
    expect(models.map(m => m.category)).toEqual(
      models.map(m => (m.id.startsWith('c-') ? 'censored' : 'uncensored')),
    );
    expect(models.filter(m => kindFieldProblems(m).length)).toEqual([]);
  });

  it('states thinking, tools, sampler and revision of every listed model', () => {
    const listed = models.filter(m => m.star && !m.excluded);
    expect(listed.length).toBeGreaterThanOrEqual(33);
    // The test above checks the values, but it skips a field that is absent.
    const missing = listed.flatMap(m =>
      ['thinking', 'tools', 'sampler', 'revision']
        .filter(field => !(field in m))
        .map(field => `${m.id} ${field}`),
    );
    expect(missing).toEqual([]);
  });

  it('keeps the 7 restricted listed models link-only', () => {
    const links = models.filter(
      m => m.star && m.redistribution === 'link-only',
    );
    expect(links.map(m => m.id).join(' ')).toBe(
      'small-01 small-05 medium-04 medium-10 large-04 large-10 c-medium-01',
    );
    for (const m of models) {
      expect(m.baseReleased).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      for (const field of ['baseModel', 'quant', 'license'] as const) {
        expect(m[field]).toMatch(/\S/);
      }
      // Only an uncensored build has a maker and a method of the change.
      for (const field of ['uncensoredBy', 'method'] as const) {
        if (m.category === 'uncensored') {
          expect(m[field]).toMatch(/\S/);
        } else {
          expect(m).not.toHaveProperty(field);
        }
      }
      expect(['link-only', 'allowed']).toContain(m.redistribution);
      if (m.redistribution === 'allowed') {
        expect(m.license).toMatch(/^(apache-2\.0|mit)\b/);
      }
    }
  });
});

// A candidate has its facts in the file but is not in the app: `star` is set
// only after its device test.
describe('censored candidates', () => {
  const censored = models.filter(m => m.category === 'censored');
  const candidates = censored.filter(m => !m.star);
  const cardOf = (m: (typeof models)[number]) =>
    candidateDetails(m.sha256, copy.models.descriptions);

  // Per card: the rank of the model that is listed today, then the number of
  // candidates for text, image, audio, and image with audio.
  it.each([
    ['small', 5, [4, 5, 0, 0]],
    ['medium', 17, [7, 5, 1, 3]],
    ['large', 12, [6, 3, 0, 2]],
  ] as const)(
    'ranks the %s candidates in the approved order',
    (tier, listedRank, perKind) => {
      const pool = candidates.filter(m => m.sizeClass === tier);
      expect(
        KIND_CLASSES.map(
          kind => pool.filter(m => kindClass(m) === kind).length,
        ),
      ).toEqual(perKind);
      const ranks = pool.map(m => m.rank);
      expect(ranks).toEqual([...ranks].sort((x, y) => x - y));
      expect(censored.find(m => m.id === `c-${tier}-01`)?.rank).toBe(
        listedRank,
      );
    },
  );

  it('states the facts of every candidate and pins a projector for all but text', () => {
    expect(candidates.length).toBeGreaterThan(0);
    for (const m of candidates) {
      expect(m).toMatchObject({
        excluded: false,
        thinking: expect.any(String),
        tools: expect.any(Boolean),
        sampler: {temperature: expect.any(Number), source: expect.any(String)},
        revision: expect.any(String),
      });
      expect(m).not.toHaveProperty('testedOn');
      expect(Boolean(m.projector)).toBe(kindClass(m) !== 'text');
    }
  });

  it('describes every candidate in 2 sentences that name no other catalog model', () => {
    const names = models.flatMap(m => cardOf(m)?.displayName ?? []);
    for (const m of candidates) {
      const {displayName = '', cardUrl, description = ''} = cardOf(m) ?? {};
      expect(cardUrl).toBe('https://huggingface.co/' + m.hfModelId);
      expect(description).toMatch(/^[A-Z].*\.$/);
      expect(description.split(/(?<=[.!?])\s+/)).toHaveLength(2);
      expect(names.filter(name => name === displayName)).toHaveLength(1);
      expect(names.filter(name => description.includes(name))).toEqual([]);
    }
  });
});
