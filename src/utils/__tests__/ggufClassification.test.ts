import {
  classifyGGUFMetadata,
  classifyGGUFFilename,
  classifyGGUFModel,
  clearRemoteGGUFProbeCache,
  headerSummaryToPartialMetadata,
  isNonChatModel,
  isStandaloneChatModel,
  probeRemoteGGUFClassification,
} from '../ggufClassification';
import {
  groupSplitGGUFFiles,
  mergeFileDetailsIntoSiblings,
  normalizeModelSiblings,
  parseSplitGGUFFilename,
} from '../hf';
import {getAddonFiles, getLLMFiles} from '../multimodalHelpers';
import {evaluatePreDownloadFit, sortModelFilesByFit} from '../preDownloadFit';
import {FixtureType, GGUFFixture, rangeFetchFor} from './ggufFixture';
import type {HuggingFaceModel, ModelFile} from '../types';

const GB = 1e9;
const MB = 1e6;

describe('GGUF helper classification (metadata first, filename second)', () => {
  beforeEach(() => {
    clearRemoteGGUFProbeCache();
  });

  describe('explicit draft attachments', () => {
    it('recognizes a draft without filename hints while metadata is pending', () => {
      expect(
        classifyGGUFModel({filename: 'small.gguf', modelType: 'draft'}),
      ).toMatchObject({
        role: 'draft',
        isStandaloneChat: false,
      });
    });

    it('keeps a paired language model in its draft role after the header loads', () => {
      const file = {
        filename: 'small.gguf',
        ggufMetadata: {architecture: 'llama', nextn_predict_layers: 0},
      };
      expect(isStandaloneChatModel(file)).toBe(true);
      expect(
        classifyGGUFModel({...file, modelType: 'draft', ggufRole: 'chat'}).role,
      ).toBe('draft');
    });

    it('keeps a more specific non-chat role from the header', () => {
      expect(
        classifyGGUFModel({
          modelType: 'draft',
          ggufMetadata: {architecture: 'llama', split_no: 1, split_count: 3},
        }).role,
      ).toBe('shard');
    });
  });

  describe('content/metadata detection overrides generic filenames', () => {
    it('classifies dflash by GGUF architecture & target_layers even when renamed', () => {
      const verdict = classifyGGUFModel({
        filename: 'completely-generic-model.gguf',
        ggufMetadata: {
          architecture: 'dflash',
          general_type: 'model',
          general_tags: ['speculative-decoding', 'dflash2'],
          has_target_layers: true,
          n_layers: 5,
        },
      });
      expect(verdict.role).toBe('draft');
      expect(verdict.source).toBe('metadata');
      expect(verdict.isStandaloneChat).toBe(false);
      expect(isNonChatModel({ggufMetadata: {architecture: 'dflash'}})).toBe(
        true,
      );
    });

    it('classifies mmproj / clip image projector by GGUF metadata even when renamed', () => {
      const verdict = classifyGGUFModel({
        filename: '1gb-model.gguf',
        ggufMetadata: {
          architecture: 'clip',
          general_type: 'mmproj',
          has_vision_encoder: true,
          projector_type: 'qwen3vl_merger',
        },
      });
      expect(verdict.role).toBe('projector');
      expect(verdict.source).toBe('metadata');
      expect(verdict.isStandaloneChat).toBe(false);
    });

    it('classifies MTP-only draft (missing blk.0.* trunk) by metadata even when renamed', () => {
      const verdict = classifyGGUFModel({
        filename: 'renamed-1580mb-chat.gguf',
        ggufMetadata: {
          architecture: 'qwen4exp',
          general_type: 'model',
          n_layers: 41,
          nextn_predict_layers: 1,
          has_trunk: false,
        },
      });
      expect(verdict.role).toBe('draft');
      expect(verdict.source).toBe('metadata');
      expect(verdict.isStandaloneChat).toBe(false);
    });

    it('classifies imatrix, LoRA adapter, engram, and secondary split shards by metadata', () => {
      expect(classifyGGUFMetadata({general_type: 'imatrix'})?.role).toBe(
        'helper',
      );
      expect(
        classifyGGUFMetadata({general_type: 'adapter', adapter_type: 'lora'})
          ?.role,
      ).toBe('helper');
      expect(classifyGGUFMetadata({architecture: 'engram'})?.role).toBe(
        'helper',
      );
      expect(classifyGGUFMetadata({split_no: 1, split_count: 2})?.role).toBe(
        'shard',
      );
    });

    it('lets valid chat metadata override an ambiguous filename', () => {
      const verdict = classifyGGUFModel({
        filename: 'dflash-chat-wrapper.gguf',
        ggufMetadata: {
          architecture: 'qwen35',
          general_type: 'model',
          n_layers: 32,
          nextn_predict_layers: 0,
        },
      });
      expect(verdict.role).toBe('chat');
      expect(verdict.source).toBe('metadata');
      expect(verdict.isStandaloneChat).toBe(true);
    });
  });

  describe('remote HTTP Range header probe classifies binary GGUFs by content', () => {
    it('identifies dflash, mmproj, and trunkless mtp from binary GGUF headers', async () => {
      const dflashBin = new GGUFFixture()
        .kv('general.architecture', {type: FixtureType.STRING, value: 'dflash'})
        .kv('general.type', {type: FixtureType.STRING, value: 'model'})
        .kv('dflash.block_count', {type: FixtureType.UINT32, value: 5})
        .tensor('blk.0.attn_k.weight')
        .build();

      const mmprojBin = new GGUFFixture()
        .kv('general.architecture', {type: FixtureType.STRING, value: 'clip'})
        .kv('general.type', {type: FixtureType.STRING, value: 'mmproj'})
        .kv('clip.has_vision_encoder', {type: FixtureType.BOOL, value: true})
        .tensor('v.blk.0.ln1.weight')
        .build();

      const mtpDraftBin = new GGUFFixture()
        .kv('general.architecture', {
          type: FixtureType.STRING,
          value: 'qwen4exp',
        })
        .kv('qwen4exp.block_count', {type: FixtureType.UINT32, value: 41})
        .kv('qwen4exp.nextn_predict_layers', {
          type: FixtureType.UINT32,
          value: 1,
        })
        .tensor('blk.40.nextn.enorm.weight')
        .build();

      const realChatBin = new GGUFFixture()
        .kv('general.architecture', {type: FixtureType.STRING, value: 'qwen35'})
        .kv('general.type', {type: FixtureType.STRING, value: 'model'})
        .kv('qwen35.block_count', {type: FixtureType.UINT32, value: 32})
        .kv('qwen35.nextn_predict_layers', {
          type: FixtureType.UINT32,
          value: 1,
        })
        .tensor('blk.0.attn_q.weight')
        .tensor('blk.0.nextn.embed_tokens.weight')
        .build();

      const dflashProbe = await probeRemoteGGUFClassification(
        'https://example.test/renamed-a.gguf',
        {fetchImpl: rangeFetchFor(dflashBin), filename: 'renamed-a.gguf'},
      );
      expect(dflashProbe?.classification.role).toBe('draft');
      expect(dflashProbe?.classification.source).toBe('metadata');

      const mmprojProbe = await probeRemoteGGUFClassification(
        'https://example.test/renamed-b.gguf',
        {fetchImpl: rangeFetchFor(mmprojBin), filename: 'renamed-b.gguf'},
      );
      expect(mmprojProbe?.classification.role).toBe('projector');
      expect(mmprojProbe?.classification.source).toBe('metadata');

      const mtpProbe = await probeRemoteGGUFClassification(
        'https://example.test/renamed-c.gguf',
        {fetchImpl: rangeFetchFor(mtpDraftBin), filename: 'renamed-c.gguf'},
      );
      expect(mtpProbe?.classification.role).toBe('draft');
      expect(mtpProbe?.classification.source).toBe('metadata');

      const chatProbe = await probeRemoteGGUFClassification(
        'https://example.test/real-chat.gguf',
        {fetchImpl: rangeFetchFor(realChatBin), filename: 'real-chat.gguf'},
      );
      expect(chatProbe?.classification.role).toBe('chat');
      expect(chatProbe?.classification.isStandaloneChat).toBe(true);
    });

    it('converts GGUFHeaderSummary into partial metadata with derived role', () => {
      const partial = headerSummaryToPartialMetadata({
        version: 3,
        tensorCount: 334,
        kvCount: 28,
        generalType: 'mmproj',
        architecture: 'clip',
        nextnPredictLayers: 0,
        hasTargetLayers: false,
        hasVisionEncoder: true,
        hasAudioEncoder: false,
      });
      expect(partial.ggufRole).toBe('projector');
    });
  });

  describe('2nd-signal filename and folder rules (exact incident files)', () => {
    it.each([
      ['MTP/dflash-Qwen4-35B-A3B-Q4_K_M.gguf', 'draft'],
      ['dflash-Qwen4-35B-A3B-Q4_K_M.gguf', 'draft'],
      ['MTP/dflash-Qwen4-35B-A3B-Q8_0.gguf', 'draft'],
      ['MTP/mtp-Qwen4-35B-A3B-Q4_K.gguf', 'draft'],
      ['MTP/mtp-Qwen4-35B-A3B-Q5_K.gguf', 'draft'],
      ['MTP/mtp-Qwen4-35B-A3B-Q6_K.gguf', 'draft'],
      ['MTP/custom-helper.gguf', 'draft'],
      ['mmproj-BF16.gguf', 'projector'],
      ['mmproj-F16.gguf', 'projector'],
      ['mmproj-F32.gguf', 'projector'],
      ['imatrix-Qwen4.gguf', 'helper'],
      ['engram/Qwen4-engram.gguf', 'helper'],
      ['engram-memory-Q4_K_M.gguf', 'helper'],
      ['UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00002-of-00002.gguf', 'shard'],
    ] as const)('marks %s as non-chat (%s)', (filename, expectedRole) => {
      const result = classifyGGUFFilename(filename);
      expect(result.role).toBe(expectedRole);
      expect(result.isStandaloneChat).toBe(false);
      expect(isStandaloneChatModel({rfilename: filename})).toBe(false);
    });

    it.each([
      'Qwen3.5-4B-Q4_0.gguf',
      'gemma-4-E2B-it-Q4_0.gguf',
      'LFM3-1.7B-QAD-Q4_0.gguf',
      'UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf',
    ])('keeps real chat model %s loadable', filename => {
      expect(isStandaloneChatModel({rfilename: filename})).toBe(true);
    });
  });
});

describe('Split-model grouping + unsloth/Qwen4-35B-A3B-GGUF pre-download fit', () => {
  const qwen4RepoId = 'unsloth/Qwen4-35B-A3B-GGUF';
  const rawQwen4Files = [
    {rfilename: 'MTP/dflash-Qwen4-35B-A3B-Q4_K_M.gguf', size: 240.36 * MB},
    {rfilename: 'MTP/mtp-Qwen4-35B-A3B-Q4_K.gguf', size: 1.578 * GB},
    {rfilename: 'mmproj-BF16.gguf', size: 0.903 * GB},
    {rfilename: 'mmproj-F16.gguf', size: 0.899 * GB},
    {
      rfilename: 'UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf',
      size: 23.664 * GB,
    },
    {
      rfilename: 'UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00002-of-00002.gguf',
      size: 11.52 * GB,
    },
    {
      rfilename: 'UD-IQ1_S/Qwen4-35B-A3B-UD-IQ1_S-00001-of-00002.gguf',
      size: 9.752 * GB,
    },
    {
      rfilename: 'UD-IQ1_S/Qwen4-35B-A3B-UD-IQ1_S-00002-of-00002.gguf',
      size: 11.52 * GB,
    },
  ];

  it('hides dflash, mtp, and mmproj from chat files and sums split parts accurately', () => {
    const normalized = normalizeModelSiblings(qwen4RepoId, rawQwen4Files);
    const chatFiles = getLLMFiles(normalized);
    const addons = getAddonFiles(normalized);

    // Helper files are NEVER offered as standalone chat models.
    expect(chatFiles.map(f => f.rfilename)).toEqual([
      'UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf',
      'UD-IQ1_S/Qwen4-35B-A3B-UD-IQ1_S-00001-of-00002.gguf',
    ]);
    expect(chatFiles.some(f => /dflash|mtp-|mmproj/i.test(f.rfilename))).toBe(
      false,
    );

    // Add-ons are separated into projectors and drafts.
    expect(addons.projectors.map(f => f.rfilename)).toEqual([
      'mmproj-BF16.gguf',
      'mmproj-F16.gguf',
    ]);
    expect(addons.drafts.map(f => f.rfilename)).toEqual([
      'MTP/dflash-Qwen4-35B-A3B-Q4_K_M.gguf',
      'MTP/mtp-Qwen4-35B-A3B-Q4_K.gguf',
    ]);

    // Real total size of UD-Q4_K_M = 23.664 + 11.520 = 35.184 GB across 2 parts.
    const q4 = chatFiles[0];
    expect(q4.splitCount).toBe(2);
    expect(q4.isCompleteSplit).toBe(true);
    expect(q4.size).toBeCloseTo(35.184 * GB, -5);
  });

  it('updates split total sizes when HF tree details arrive later', () => {
    const initial = normalizeModelSiblings(qwen4RepoId, [
      {rfilename: 'UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf'},
      {rfilename: 'UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00002-of-00002.gguf'},
    ]);
    const merged = mergeFileDetailsIntoSiblings(qwen4RepoId, initial, [
      {
        type: 'file',
        oid: 'a',
        size: 23_664_000_000,
        path: 'UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf',
      },
      {
        type: 'file',
        oid: 'b',
        size: 11_520_000_000,
        path: 'UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00002-of-00002.gguf',
      },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].size).toBe(35_184_000_000);
    expect(merged[0].splitParts).toHaveLength(2);
  });

  it('produces Fits, Fits with a smaller context, and Will not fit verdicts on an 11.65 GB phone and sorts fits first', () => {
    const s25Ram = 11.65 * GB;
    const files: ModelFile[] = groupSplitGGUFFiles([
      {
        rfilename: 'UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf',
        size: 23.664 * GB,
      },
      {
        rfilename: 'UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00002-of-00002.gguf',
        size: 11.52 * GB,
      },
      {
        // ~7.6 GB model with 4096 ctx needs downgrade to 2048 ctx on 11.65 GB Android
        rfilename: 'MidSize-14B-Q4_K_M.gguf',
        size: 7.6 * GB,
      },
      {
        rfilename: 'Qwen3.5-4B-Q4_0.gguf',
        size: 2.58 * GB,
      },
    ]);

    const fakeRepo = {siblings: files} as unknown as HuggingFaceModel;

    const sorted = sortModelFilesByFit(files, fakeRepo, {
      deviceMemoryBytes: s25Ram,
      platformOS: 'android',
      contextInitParams: {n_ctx: 4096, n_batch: 512, n_ubatch: 512},
      includeVisionProjector: false,
    });

    expect(sorted.map(s => s.file.rfilename)).toEqual([
      'Qwen3.5-4B-Q4_0.gguf',
      'MidSize-14B-Q4_K_M.gguf',
      'UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf',
    ]);

    expect(sorted[0].fit.kind).toBe('fits');
    expect(sorted[0].fit.canOneTapDownload).toBe(true);

    expect(sorted[1].fit.kind).toBe('fits_smaller_context');
    expect(sorted[1].fit.canOneTapDownload).toBe(true);

    expect(sorted[2].fit.kind).toBe('will_not_fit');
    expect(sorted[2].fit.canOneTapDownload).toBe(false);
    expect(sorted[2].fit.totalDownloadBytes).toBeCloseTo(35.184 * GB, -5);

    const directCheck = evaluatePreDownloadFit(files[0], fakeRepo, {
      deviceMemoryBytes: s25Ram,
      platformOS: 'android',
      includeVisionProjector: false,
    });
    expect(directCheck.kind).toBe('will_not_fit');
    expect(directCheck.canOneTapDownload).toBe(false);
  });

  it('rejects split GGUF filenames where shard exceeds total', () => {
    expect(
      parseSplitGGUFFilename('Model-Q4_K_M-00003-of-00002.gguf'),
    ).toBeNull();
    const grouped = groupSplitGGUFFiles([
      {rfilename: 'Model-Q4_K_M-00001-of-00002.gguf', size: 100},
      {rfilename: 'Model-Q4_K_M-00003-of-00002.gguf', size: 100},
    ]);
    const part1 = grouped.find(
      f => f.rfilename === 'Model-Q4_K_M-00001-of-00002.gguf',
    );
    expect(part1?.isCompleteSplit).toBe(false);
  });
});
