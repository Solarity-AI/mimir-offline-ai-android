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
// MemTotal read on a Galaxy S25 Ultra (SM-S938U1): 11,379,720 kB.
const GALAXY_S25_ULTRA_TOTAL_BYTES = 11_379_720 * 1024;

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
    // Pin the exact file tested for visible answers. File size alone cannot
    // distinguish a completed short answer from an interrupted generation.
    expect(large.hfRepo).toBe(
      'mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF',
    );
    expect(large.hfFilename).toBe('Huihui-Qwen3.5-9B-abliterated.Q3_K_M.gguf');
    expect(large.id).toBe(`${large.hfRepo}/${large.hfFilename}`);
    expect(large.sizeBytes).toBe(4_616_185_216);
    expect(large.sha256).toBe(
      '5a9dd2c815674a38ee8f1d8c5beddda609dd6ae8a3142e451de45333a074cfd0',
    );
    expect(large.sizeBytes).toBeGreaterThan(medium.sizeBytes);
    expect(large.sizeBytes).toBeLessThan(5.0e9);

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

  it('adds the projector of an entry as its own pinned file', () => {
    const [entry] = RECOMMENDED_DEFAULT_MODELS;
    const projector = {
      hfRepo: 'owner/sample-projector-GGUF',
      hfFilename: 'mmproj-F16.gguf',
      size: 900_000_000,
      sha256: 'b'.repeat(64),
      revision: '0123456789abcdef0123456789abcdef01234567',
    };

    const {hfModel, modelFile} = toRecommendedDownloadPair({
      ...entry,
      projector,
    });

    expect(hfModel.siblings).toEqual([
      modelFile,
      expect.objectContaining({
        rfilename: projector.hfFilename,
        size: projector.size,
        url: `https://huggingface.co/${projector.hfRepo}/resolve/${projector.revision}/${projector.hfFilename}`,
        lfs: expect.objectContaining({oid: projector.sha256}),
        pinned: true,
        ggufRole: 'projector',
      }),
    ]);
    expect(modelFile.size).toBe(entry.sizeBytes);
    expect(toRecommendedDownloadPair(entry).hfModel.siblings).toHaveLength(1);
  });

  it('pins a catalog file and downloads the revision of its entry', () => {
    const [entry] = RECOMMENDED_DEFAULT_MODELS;
    const revision = '0123456789abcdef0123456789abcdef01234567';

    const {hfModel, modelFile} = toRecommendedDownloadPair({
      ...entry,
      revision,
    });

    expect(modelFile.pinned).toBe(true);
    expect(modelFile.url).toBe(
      `https://huggingface.co/${entry.hfRepo}/resolve/${revision}/${entry.hfFilename}`,
    );
    expect(hfModel.siblings).toEqual([modelFile]);
    expect(toRecommendedDownloadPair(entry).modelFile.pinned).toBe(true);
  });

  it('fits all 3 defaults on a 12 GB Android phone (11.65 GB total with 4.28 GB available)', () => {
    for (const deviceMemoryBytes of [
      GALAXY_S25_ULTRA_TOTAL_BYTES,
      S25_ULTRA_RAM_BYTES,
    ])
      for (const entry of RECOMMENDED_DEFAULT_MODELS) {
        const {hfModel, modelFile} = toRecommendedDownloadPair(entry);
        const fit = evaluatePreDownloadFit(modelFile, hfModel, {
          deviceMemoryBytes,
          platformOS: 'android',
          includeVisionProjector: false,
          availableBytes: 4_178_136 * 1024,
        });
        expect(fit.canOneTapDownload).toBe(true);
        expect(fit.kind).toBe('fits');
      }
  });

  // #119: the 7.36 GB Large of v0.1.0-mvp.5 passed this check against the whole
  // RAM, but the phone only ever had 3.4 GB to 5.8 GB available, so the load
  // was refused or the app was killed. Plan against real available memory.
  it('never offers a 7.36 GB model as a default on an 11.65 GB phone', () => {
    const [, , large] = RECOMMENDED_DEFAULT_MODELS;
    const {hfModel, modelFile} = toRecommendedDownloadPair({
      ...large,
      hfRepo: 'mradermacher/Ornith-1.5-9B-uncensored-GGUF',
      hfFilename: 'Ornith-1.5-9B-uncensored.Q6_K.gguf',
      sizeBytes: 7_359_259_808,
    });
    const fit = evaluatePreDownloadFit(modelFile, hfModel, {
      deviceMemoryBytes: GALAXY_S25_ULTRA_TOTAL_BYTES,
      platformOS: 'android',
      includeVisionProjector: false,
      availableBytes: 4_178_136 * 1024,
    });
    // An optional download still needs a useful free-memory requirement,
    // even when the caller only has a total-RAM estimate.
    const catalog = evaluatePreDownloadFit(modelFile, hfModel, {
      deviceMemoryBytes: GALAXY_S25_ULTRA_TOTAL_BYTES,
      platformOS: 'android',
      includeVisionProjector: false,
    });
    expect(catalog.canOneTapDownload).toBe(true);
    expect(catalog.freeBytesAtSettings).toBeGreaterThan(5.8e9);
    expect(catalog.freeBytesAtSettings).toBe(fit.freeBytesAtSettings);
    expect(fit.kind).toBe('will_not_fit');
    expect(fit.canOneTapDownload).toBe(false);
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
