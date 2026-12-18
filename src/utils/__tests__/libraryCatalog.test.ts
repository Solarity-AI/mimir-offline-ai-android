import {models} from '../../../e2e/fixtures/verified-candidates.json';
import {LIBRARY_CATALOG, sizeTier} from '../libraryCatalog';
import {
  MAX_FILE_BYTES,
  toRecommendedDownloadPair,
  VERIFIED_MODELS,
} from '../recommendedModels';

it('lists the 30 selected files plus 3 single-file instruction models without inventing verification', () => {
  const catalog = LIBRARY_CATALOG;
  expect(new Set(catalog.map(m => m.sha256)).size).toBe(33);
  expect(
    catalog
      .filter(m => m.category === 'uncensored')
      .map(m => m.sha256)
      .sort(),
  ).toEqual(
    models
      .filter(m => m.star && !m.excluded)
      .map(m => m.sha256)
      .sort(),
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

it('keeps boundary values inclusive and oversize files in Large', () => {
  expect(
    [0.9e9, 1.3e9, 1.3e9 + 1, 3.5e9, 3.5e9 + 1, 5.9e9, 7.4e9].map(sizeTier),
  ).toEqual(['small', 'small', 'medium', 'medium', 'large', 'large', 'large']);
});
