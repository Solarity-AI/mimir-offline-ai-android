import {evaluatePreDownloadFit} from '../preDownloadFit';
import {
  DEFAULT_RECOMMENDED_TIER,
  RECOMMENDED_12GB_MODELS,
  RECOMMENDED_DEFAULT_MODELS,
  getRecommendedModelsForDevice,
  toRecommendedDownloadPair,
} from '../recommendedModels';

const SHA256_RE = /^[0-9a-f]{64}$/;
const S25_ULTRA_RAM_BYTES = 11_650_000_000;

describe('recommendedModels (Small, Medium, Large uncensored defaults)', () => {
  it('defines 3 ordered tiers with Small as default', () => {
    expect(DEFAULT_RECOMMENDED_TIER).toBe('small');
    expect(RECOMMENDED_DEFAULT_MODELS).toHaveLength(3);
    expect(RECOMMENDED_12GB_MODELS).toEqual(RECOMMENDED_DEFAULT_MODELS);
    expect(RECOMMENDED_DEFAULT_MODELS.map(m => m.tier)).toEqual([
      'small',
      'medium',
      'large',
    ]);
    expect(RECOMMENDED_DEFAULT_MODELS.map(m => m.tierLabel)).toEqual([
      'Small',
      'Medium',
      'Large',
    ]);
  });

  it('pins real sizes, RAM needs, summaries, SHA-256s and standalone chat GGUF URLs', () => {
    const [small, medium, large] = RECOMMENDED_DEFAULT_MODELS;

    expect(small.sizeBytes).toBeGreaterThan(0.7e9);
    expect(small.sizeBytes).toBeLessThan(1.5e9);
    expect(medium.sizeBytes).toBeGreaterThan(3.0e9);
    expect(medium.sizeBytes).toBeLessThan(5.0e9);
    expect(large.sizeBytes).toBeGreaterThan(6.5e9);
    expect(large.sizeBytes).toBeLessThan(8.2e9);

    for (const entry of RECOMMENDED_DEFAULT_MODELS) {
      expect(entry.sha256).toMatch(SHA256_RE);
      expect(entry.minRamGb).toBeGreaterThanOrEqual(2);
      expect(entry.summary.trim().length).toBeGreaterThan(10);
      expect(entry.hfFilename.endsWith('.gguf')).toBe(true);

      const {hfModel, modelFile} = toRecommendedDownloadPair(entry);
      expect(hfModel.id).toBe(entry.hfRepo);
      expect(modelFile.rfilename).toBe(entry.hfFilename);
      expect(modelFile.size).toBe(entry.sizeBytes);
      expect(modelFile.lfs?.oid).toBe(entry.sha256);
      expect(modelFile.lfs?.size).toBe(entry.sizeBytes);
      expect(modelFile.ggufRole).toBe('chat');
      expect(modelFile.url).toBe(
        `https://huggingface.co/${entry.hfRepo}/resolve/main/${entry.hfFilename}`,
      );
    }
  });

  it('fits all 3 defaults on a 12 GB Android phone (11.65 GB reported)', () => {
    for (const entry of RECOMMENDED_DEFAULT_MODELS) {
      const {hfModel, modelFile} = toRecommendedDownloadPair(entry);
      const fit = evaluatePreDownloadFit(modelFile, hfModel, {
        deviceMemoryBytes: S25_ULTRA_RAM_BYTES,
        platformOS: 'android',
        includeVisionProjector: false,
      });
      expect(fit.canOneTapDownload).toBe(true);
      expect(fit.kind).toBe('fits');
    }
  });

  it('keeps Small downloadable even on a 3 GB Android phone while rejecting Large', () => {
    const [small, , large] = RECOMMENDED_DEFAULT_MODELS;
    const smallPair = toRecommendedDownloadPair(small);
    const largePair = toRecommendedDownloadPair(large);

    const smallFit = evaluatePreDownloadFit(
      smallPair.modelFile,
      smallPair.hfModel,
      {
        deviceMemoryBytes: 3_000_000_000,
        platformOS: 'android',
        includeVisionProjector: false,
      },
    );
    expect(smallFit.canOneTapDownload).toBe(true);

    const largeFit = evaluatePreDownloadFit(
      largePair.modelFile,
      largePair.hfModel,
      {
        deviceMemoryBytes: 3_000_000_000,
        platformOS: 'android',
        includeVisionProjector: false,
      },
    );
    expect(largeFit.kind).toBe('will_not_fit');
    expect(largeFit.canOneTapDownload).toBe(false);
  });

  it('returns the 3 defaults for 12 GB class devices and empty below 10 GB', () => {
    expect(getRecommendedModelsForDevice(S25_ULTRA_RAM_BYTES)).toHaveLength(3);
    expect(getRecommendedModelsForDevice(8_000_000_000)).toHaveLength(0);
  });
});
