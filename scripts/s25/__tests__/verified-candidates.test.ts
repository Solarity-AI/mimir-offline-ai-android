import {models} from '../../../e2e/fixtures/verified-candidates.json';
import copy from '../../../src/locales/en.json';
import {kindFieldProblems} from '../../../src/utils/modelKinds';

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
    expect(models).toHaveLength(63);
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
    expect(paths.size).toBe(64);
    expect(hashes.size).toBe(64);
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
