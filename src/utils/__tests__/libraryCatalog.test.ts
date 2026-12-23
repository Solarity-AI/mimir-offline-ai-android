import {models} from '../../../e2e/fixtures/verified-candidates.json';
import {LIBRARY_CATALOG, sizeTier} from '../libraryCatalog';
import {
  MAX_FILE_BYTES,
  toRecommendedDownloadPair,
  VERIFIED_MODELS,
} from '../recommendedModels';

const listed = models.filter(m => m.star && !m.excluded);

it('lists every selected file of the catalog file in its category without inventing verification', () => {
  const catalog = LIBRARY_CATALOG;
  expect(new Set(catalog.map(m => m.sha256)).size).toBe(33);
  expect(catalog.map(m => [m.sha256, m.category])).toEqual(
    listed.map(m => [m.sha256, m.category]),
  );
  for (const tier of ['small', 'medium', 'large'] as const) {
    const group = catalog.filter(m => m.tier === tier);
    expect(group.filter(m => m.category === 'uncensored')).toHaveLength(10);
    expect(group.filter(m => m.category === 'censored')).toHaveLength(1);
    for (const entry of group) {
      expect(entry.sizeBytes).toBeLessThanOrEqual(MAX_FILE_BYTES[tier]);
      expect(sizeTier(entry.sizeBytes)).toBe(tier);
      expect(entry.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(entry.hfFilename).not.toMatch(/-of-0000[2-9]/);
      expect(toRecommendedDownloadPair(entry).modelFile.lfs?.oid).toBe(
        entry.sha256,
      );
      expect('verifiedOn' in entry).toBe(
        VERIFIED_MODELS.some(m => m.sha256 === entry.sha256),
      );
    }
  }
});

it('shows the same 33 models in the same order while candidates wait for their device test', () => {
  const waiting = models.filter(m => m.category === 'censored' && !m.star);
  expect(waiting.length).toBeGreaterThan(0);
  const numbers = Array.from({length: 10}, (_, i) =>
    String(i + 1).padStart(2, '0'),
  );
  expect(
    LIBRARY_CATALOG.map(
      entry => models.find(m => m.sha256 === entry.sha256)?.id,
    ),
  ).toEqual([
    ...['small', 'medium', 'large'].flatMap(tier =>
      numbers.map(n => `${tier}-${n}`),
    ),
    'c-small-01',
    'c-medium-01',
    'c-large-01',
  ]);
});

it('keeps the 3 censored models that were written in code before', () => {
  const censored = LIBRARY_CATALOG.filter(m => m.category === 'censored');
  expect(censored.map(m => [m.summary, m.sizeBytes, m.sha256])).toEqual([
    [
      'Qwen2.5 1.5B Instruct · Q4_K_M',
      1_117_320_736,
      '6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e',
    ],
    [
      'Qwen2.5 3B Instruct · Q4_K_M',
      2_104_932_768,
      '626b4a6678b86442240e33df819e00132d3ba7dddfe1cdc4fbb18e0a9615c62d',
    ],
    [
      'Qwen2.5 7B Instruct · Q3_K_M',
      3_808_391_072,
      'a96b16179dc6cc9afdf0cf7a96a80c199cbd00b9be207c3465be21cb721cca5e',
    ],
  ]);
});

it('carries the category and every kind field from the catalog file, also for a verified file', () => {
  const fields = {
    kindsIn: ['text', 'image'],
    kindsOut: ['text'],
    thinking: 'switch',
    tools: true,
    sampler: {temperature: 0.7, top_p: 0.8, source: 'default'},
    projector: {
      hfRepo: 'maker/model-GGUF',
      hfFilename: 'mmproj-model-f16.gguf',
      size: 1_000,
      sha256: 'a'.repeat(64),
      revision: 'b'.repeat(40),
    },
    revision: 'c'.repeat(40),
    testedOn: [{device: 'Pixel 10', date: '2026-12-22', tokensPerSecond: 9.5}],
  };
  const [uncensored] = listed;
  const censored = listed.find(m => m.category === 'censored')!;
  jest.isolateModules(() => {
    jest.doMock('../../../e2e/fixtures/verified-candidates.json', () => ({
      models: [uncensored, censored].map(m => ({...m, ...fields})),
    }));
    jest.doMock('../verifiedModels', () => ({
      VERIFIED_MODELS: [{sha256: uncensored.sha256, displayName: 'Verified'}],
    }));
    expect(require('../libraryCatalog').LIBRARY_CATALOG).toMatchObject([
      {...fields, category: 'uncensored', displayName: 'Verified'},
      {...fields, category: 'censored', displayName: 'Qwen2.5 1.5B Instruct'},
    ]);
  });
  jest.dontMock('../../../e2e/fixtures/verified-candidates.json');
  jest.dontMock('../verifiedModels');
});

it('keeps boundary values inclusive and oversize files in Large', () => {
  expect(
    [0.9e9, 1.3e9, 1.3e9 + 1, 3.5e9, 3.5e9 + 1, 5.9e9, 7.4e9].map(sizeTier),
  ).toEqual(['small', 'small', 'medium', 'medium', 'large', 'large', 'large']);
});
