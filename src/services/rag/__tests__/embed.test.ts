import DeviceInfo from 'react-native-device-info';
import {autorun, runInAction} from 'mobx';
import {initWhisper} from 'whisper.rn';

import {modelStore} from '../../../store';
import {ASR_TIERS, whisperAsrEngine} from '../../asr';
import {check, checkNow, need} from '../../memory';
import {
  EMBEDDING_MODEL_CANDIDATES,
  EmbeddingMemoryError,
  LocalEmbedder,
  normalizeVector,
  type EmbeddingContextLike,
} from '../embed';

describe('on-device llama.rn embedder (#30)', () => {
  const makeMockContext = (
    vector: number[] = [3, 4],
  ): EmbeddingContextLike & {
    embedding: jest.Mock;
    release: jest.Mock;
  } => ({
    tokenize: async text => ({tokens: text.split(' ').map((_, i) => i)}),
    embedding: jest.fn(async () => ({embedding: vector})),
    release: jest.fn(async () => undefined),
  });

  it('normalizes vectors to unit length and handles zero vectors safely', () => {
    const unit = normalizeVector([3, 4]);
    expect(unit).toBeInstanceOf(Float32Array);
    expect(unit[0]).toBeCloseTo(0.6, 5);
    expect(unit[1]).toBeCloseTo(0.8, 5);

    const zero = normalizeVector([0, 0, 0]);
    expect(Array.from(zero)).toEqual([0, 0, 0]);
  });

  it('tells an observer when it loads and when it is released', async () => {
    const embedder = new LocalEmbedder({
      initContext: jest.fn(async () => makeMockContext()),
      checkMemory: async () => ({
        kind: 'checked',
        status: 'fits',
        needBytes: 0,
        fitBytes: 0,
        totalBytes: 0,
        rows: [],
      }),
    });
    const seen: number[] = [];
    const stop = autorun(() => seen.push(embedder.residentBytes));

    await embedder.load({modelPath: '/models/search.gguf', runtimeBytes: 7});
    await embedder.release();
    stop();

    expect(seen).toEqual([0, 7, 0]);
  });

  it('counts embedBytes inside the memory planner need() and check()', () => {
    const embedBytes =
      EMBEDDING_MODEL_CANDIDATES['bge-small-en-v1.5'].runtimeBytes;
    const {rows, needBytes} = need({
      chat: {kind: 'chat', residentBytes: 2 * 1024 * 1024 * 1024},
      embedBytes,
    });
    expect(rows).toContainEqual({kind: 'embed', bytes: embedBytes});
    expect(needBytes).toBe(2 * 1024 * 1024 * 1024 + embedBytes);

    const smallRam = check(
      {
        chat: {kind: 'chat', residentBytes: 16 * 1024 * 1024 * 1024},
        embedBytes,
      },
      'load',
      {state: 'read', bytes: 4 * 1024 * 1024 * 1024},
    );
    expect(smallRam.kind).toBe('checked');
    if (smallRam.kind === 'checked') {
      expect(smallRam.status).toBe('wont_fit');
    }
  });

  it('initializes llama.rn with embedding:true, prefixes queries/passages, and releases cleanly', async () => {
    const ctx = makeMockContext([0, 5, 0]);
    const initContext = jest.fn(async () => ctx);
    const checkMemory = jest.fn(async (bytes: number) => ({
      kind: 'checked' as const,
      status: 'fits' as const,
      needBytes: bytes,
      fitBytes: 8 * 1024 * 1024 * 1024,
      totalBytes: 12 * 1024 * 1024 * 1024,
      rows: [{kind: 'embed' as const, bytes}],
    }));

    const embedder = new LocalEmbedder({initContext, checkMemory});
    await embedder.load({
      modelPath: '/models/multilingual-e5-small-q8_0.gguf',
      candidateId: 'multilingual-e5-small',
    });

    expect(embedder.isLoaded).toBe(true);
    expect(embedder.residentBytes).toBe(
      EMBEDDING_MODEL_CANDIDATES['multilingual-e5-small'].runtimeBytes,
    );
    expect(initContext).toHaveBeenCalledWith(
      expect.objectContaining({
        model: '/models/multilingual-e5-small-q8_0.gguf',
        embedding: true,
        n_ctx: 512,
        n_gpu_layers: 0,
      }),
    );

    const q = await embedder.embedQuery('battery life');
    expect(ctx.embedding).toHaveBeenCalledWith('query: battery life');
    expect(q[1]).toBeCloseTo(1, 5);

    const p = await embedder.embedPassage('chunk one');
    expect(ctx.embedding).toHaveBeenCalledWith('passage: chunk one');
    expect(p).toBeInstanceOf(Float32Array);

    await embedder.release();
    expect(ctx.release).toHaveBeenCalledTimes(1);
    expect(embedder.isLoaded).toBe(false);
    expect(embedder.residentBytes).toBe(0);
  });

  it('gives the engine no text that is too long for the model', async () => {
    const ctx = makeMockContext([1, 0]);
    const embedder = new LocalEmbedder({
      initContext: async () => ctx,
      checkMemory: async () => ({kind: 'unknown'}) as any,
    });
    await embedder.load({
      modelPath: '/models/multilingual-e5-small-q8_0.gguf',
      candidateId: 'multilingual-e5-small',
    });
    const words = (count: number) => Array(count).fill('word').join(' ');

    // 512 places: the prefix has 1 token here, the start and the end 1 each,
    // and the engine wants 1 place more.
    expect(await embedder.embedPassage(words(508))).toBeInstanceOf(
      Float32Array,
    );
    expect(await embedder.embedPassage(words(509))).toBeNull();
    expect(ctx.embedding).toHaveBeenCalledTimes(1);

    await embedder.embedQuery(words(5000));
    const [question] = ctx.embedding.mock.calls[1];
    expect(question).toMatch(/^query: word word/);
    expect(question.split(' ').length).toBeLessThanOrEqual(509);
    expect(question.split(' ').length).toBeGreaterThan(450);
  });

  it('blocks loading before calling initLlama when memory planner says wont_fit or tight', async () => {
    const initContext = jest.fn();
    const checkMemory = jest.fn(async (bytes: number) => ({
      kind: 'checked' as const,
      status: 'wont_fit' as const,
      needBytes: bytes,
      fitBytes: 100,
      totalBytes: 200,
      rows: [{kind: 'embed' as const, bytes}],
    }));

    const embedder = new LocalEmbedder({initContext, checkMemory});
    await expect(
      embedder.load({modelPath: '/models/bge-small-en-v1.5-q8_0.gguf'}),
    ).rejects.toThrow(EmbeddingMemoryError);
    expect(initContext).not.toHaveBeenCalled();
    expect(embedder.isLoaded).toBe(false);
  });

  it('allows tight memory loads only when allowTight is true', async () => {
    const ctx = makeMockContext([1, 0]);
    const initContext = jest.fn(async () => ctx);
    const checkMemory = jest.fn(async (bytes: number) => ({
      kind: 'checked' as const,
      status: 'tight' as const,
      needBytes: bytes,
      fitBytes: bytes + 100,
      totalBytes: 8 * 1024 * 1024 * 1024,
      rows: [{kind: 'embed' as const, bytes}],
    }));

    const embedder = new LocalEmbedder({initContext, checkMemory});
    await expect(
      embedder.load({modelPath: '/models/bge-small-en-v1.5-q8_0.gguf'}),
    ).rejects.toThrow(EmbeddingMemoryError);

    await embedder.load({
      modelPath: '/models/bge-small-en-v1.5-q8_0.gguf',
      allowTight: true,
    });
    expect(embedder.isLoaded).toBe(true);
    expect(initContext).toHaveBeenCalledTimes(1);
  });

  it('throws a clear error when embedding before load', async () => {
    const embedder = new LocalEmbedder();
    await expect(embedder.embedQuery('hello')).rejects.toThrow(
      'Embedding context is not loaded',
    );
  });

  it('normalizes extreme-magnitude vectors without overflow/underflow and guards non-finite values', () => {
    const huge = normalizeVector([1e200, 1e200]);
    expect(huge[0]).toBeCloseTo(Math.SQRT1_2, 5);
    expect(huge[1]).toBeCloseTo(Math.SQRT1_2, 5);

    const tiny = normalizeVector([1e-200, 1e-200]);
    expect(tiny[0]).toBeCloseTo(Math.SQRT1_2, 5);
    expect(tiny[1]).toBeCloseTo(Math.SQRT1_2, 5);

    expect(Array.from(normalizeVector([Number.NaN, 1]))).toEqual([0, 0]);
    expect(Array.from(normalizeVector([Number.POSITIVE_INFINITY, 1]))).toEqual([
      0, 0,
    ]);
  });

  it('releases the newly initialized context if release() runs while load() is awaiting initContext', async () => {
    const ctx = makeMockContext([1, 0]);
    let resolveInit!: (value: EmbeddingContextLike) => void;
    const initContext = jest.fn(
      () => new Promise<EmbeddingContextLike>(r => (resolveInit = r)),
    );
    const checkMemory = jest.fn(async (bytes: number) => ({
      kind: 'checked' as const,
      status: 'fits' as const,
      needBytes: bytes,
      fitBytes: 8 * 1024 * 1024 * 1024,
      totalBytes: 12 * 1024 * 1024 * 1024,
      rows: [{kind: 'embed' as const, bytes}],
    }));

    const embedder = new LocalEmbedder({initContext, checkMemory});
    const loading = embedder.load({modelPath: '/models/a.gguf'});
    await Promise.resolve();
    await Promise.resolve();

    await embedder.release();
    resolveInit(ctx);
    await loading;

    expect(ctx.release).toHaveBeenCalledTimes(1);
    expect(embedder.isLoaded).toBe(false);
    expect(embedder.residentBytes).toBe(0);
  });

  it('releases the superseded context when two load() calls overlap', async () => {
    const ctxA = makeMockContext([1, 0]);
    const ctxB = makeMockContext([0, 1]);
    let resolveA!: (value: EmbeddingContextLike) => void;
    let resolveB!: (value: EmbeddingContextLike) => void;
    const initContext = jest
      .fn()
      .mockImplementationOnce(
        () => new Promise<EmbeddingContextLike>(r => (resolveA = r)),
      )
      .mockImplementationOnce(
        () => new Promise<EmbeddingContextLike>(r => (resolveB = r)),
      );
    const checkMemory = jest.fn(async (bytes: number) => ({
      kind: 'checked' as const,
      status: 'fits' as const,
      needBytes: bytes,
      fitBytes: 8 * 1024 * 1024 * 1024,
      totalBytes: 12 * 1024 * 1024 * 1024,
      rows: [{kind: 'embed' as const, bytes}],
    }));

    const embedder = new LocalEmbedder({initContext, checkMemory});
    const loadA = embedder.load({modelPath: '/models/a.gguf'});
    await Promise.resolve();
    const loadB = embedder.load({
      modelPath: '/models/b.gguf',
      candidateId: 'multilingual-e5-small',
    });
    await Promise.resolve();

    resolveB(ctxB);
    await loadB;
    resolveA(ctxA);
    await loadA;

    expect(ctxA.release).toHaveBeenCalledTimes(1);
    expect(ctxB.release).not.toHaveBeenCalled();
    expect(embedder.activeCandidate?.id).toBe('multilingual-e5-small');
    const q = await embedder.embedQuery('hi');
    expect(ctxB.embedding).toHaveBeenCalledWith('query: hi');
    expect(q[1]).toBeCloseTo(1, 5);
  });

  it('counts the loaded search model before an import uses it in tight memory', async () => {
    const initContext = jest.fn(async () => makeMockContext([1, 0]));
    // Without the search model there is enough memory.
    const checkMemory = async (bytes: number) =>
      ({kind: 'checked', status: bytes > 0 ? 'tight' : 'fits'}) as any;
    const embedder = new LocalEmbedder({initContext, checkMemory});
    const forImport = {modelPath: '/models/a.gguf'};
    const forQuestion = {...forImport, allowTight: true};

    await embedder.load(forQuestion);
    await expect(embedder.load(forImport)).rejects.toThrow(
      EmbeddingMemoryError,
    );
    await embedder.load(forQuestion);
    expect(initContext).toHaveBeenCalledTimes(1);
  });

  describe('next to a speech recognition model', () => {
    const TOTAL = 8e9;
    const SEARCH = EMBEDDING_MODEL_CANDIDATES['bge-small-en-v1.5'].runtimeBytes;
    const forImport = {modelPath: '/models/a.gguf'};
    const original = {
      loadedModelBytes: modelStore.loadedModelBytes,
      largestSuccessfulLoad: modelStore.largestSuccessfulLoad,
      availableMemoryCeiling: modelStore.availableMemoryCeiling,
    };

    let stubbed: typeof checkNow | undefined;

    beforeEach(() => {
      jest.mocked(DeviceInfo.getTotalMemory).mockResolvedValue(TOTAL);
      // The setup of the tests replaces it with one that always fits.
      stubbed = jest.mocked(checkNow).getMockImplementation();
      jest
        .mocked(checkNow)
        .mockImplementation(jest.requireActual('../../memory').checkNow);
      jest.mocked(initWhisper).mockResolvedValue({
        release: jest.fn(async () => undefined),
      } as any);
      runInAction(() => {
        // Room for the search model, not for a speech model as well.
        modelStore.loadedModelBytes = 3e9;
        modelStore.largestSuccessfulLoad = 3e9 + SEARCH;
        modelStore.availableMemoryCeiling = undefined;
      });
    });

    afterEach(async () => {
      await whisperAsrEngine.release();
      jest.mocked(checkNow).mockImplementation(stubbed);
      runInAction(() => Object.assign(modelStore, original));
    });

    it('refuses an import while speech recognition takes the memory', async () => {
      const initContext = jest.fn(async () => makeMockContext([1, 0]));
      const embedder = new LocalEmbedder({initContext});

      await whisperAsrEngine.preload('base');
      const error = await embedder.load(forImport).catch(reason => reason);
      expect(error).toBeInstanceOf(EmbeddingMemoryError);
      expect(error.check.rows).toContainEqual({
        kind: 'stt',
        bytes: ASR_TIERS.base.runtimeBytes,
      });
      expect(initContext).not.toHaveBeenCalled();

      await whisperAsrEngine.release();
      await embedder.load(forImport);
      expect(initContext).toHaveBeenCalledTimes(1);
    });

    it('still loads for a question', async () => {
      const initContext = jest.fn(async () => makeMockContext([1, 0]));
      const embedder = new LocalEmbedder({initContext});

      await whisperAsrEngine.preload('base');
      await embedder.load({...forImport, allowTight: true});
      expect(initContext).toHaveBeenCalledTimes(1);
    });
  });

  it('reloads when the same modelPath is loaded with a different candidateId', async () => {
    const ctx1 = makeMockContext([1, 0]);
    const ctx2 = makeMockContext([0, 1]);
    const initContext = jest
      .fn()
      .mockResolvedValueOnce(ctx1)
      .mockResolvedValueOnce(ctx2);
    const checkMemory = jest.fn(async (bytes: number) => ({
      kind: 'checked' as const,
      status: 'fits' as const,
      needBytes: bytes,
      fitBytes: 8 * 1024 * 1024 * 1024,
      totalBytes: 12 * 1024 * 1024 * 1024,
      rows: [{kind: 'embed' as const, bytes}],
    }));

    const embedder = new LocalEmbedder({initContext, checkMemory});
    await embedder.load({
      modelPath: '/models/shared.gguf',
      candidateId: 'bge-small-en-v1.5',
    });
    await embedder.load({
      modelPath: '/models/shared.gguf',
      candidateId: 'multilingual-e5-small',
    });

    expect(ctx1.release).toHaveBeenCalledTimes(1);
    expect(initContext).toHaveBeenCalledTimes(2);
    expect(embedder.activeCandidate?.id).toBe('multilingual-e5-small');
  });

  it('still refuses wont_fit when reloading an already-loaded embedder with allowTight', async () => {
    const ctx = makeMockContext([1, 0]);
    const initContext = jest.fn(async () => ctx);
    let status: 'fits' | 'wont_fit' = 'fits';
    const checkMemory = jest.fn(async (bytes: number) => ({
      kind: 'checked' as const,
      status,
      needBytes: bytes,
      fitBytes: 100,
      totalBytes: 200,
      rows: [{kind: 'embed' as const, bytes}],
    }));

    const embedder = new LocalEmbedder({initContext, checkMemory});
    await embedder.load({modelPath: '/models/a.gguf'});

    status = 'wont_fit';
    await expect(
      embedder.load({modelPath: '/models/a.gguf', allowTight: true}),
    ).rejects.toThrow(EmbeddingMemoryError);
  });

  it('does not split UTF-16 surrogate pairs when truncating an over-long query', async () => {
    const ctx: EmbeddingContextLike & {embedding: jest.Mock} = {
      tokenize: async text => ({
        tokens: Array.from(text).map((_, i) => i),
      }),
      embedding: jest.fn(async () => ({embedding: [1, 0]})),
      release: jest.fn(async () => undefined),
    };
    const embedder = new LocalEmbedder({
      initContext: async () => ctx,
      checkMemory: async () => ({kind: 'unknown'}) as any,
    });
    // nCtx = 19 -> max input tokens = 19 - 2 - 1 = 16 (prefix 'query: ' takes 7).
    // With 11 emoji (22 UTF-16 units), shrinking lands on index 17 (8 emoji + lone high surrogate),
    // which counts as 9 code points (7 + 9 = 16) and stops unless surrogate pairs are kept whole.
    await embedder.load({
      modelPath: '/models/multilingual-e5-small-q8_0.gguf',
      candidateId: 'multilingual-e5-small',
      nCtx: 19,
    });

    await embedder.embedQuery('🍎'.repeat(11));
    const [embedded] = ctx.embedding.mock.calls[0] as [string];
    for (let i = 0; i < embedded.length; i++) {
      const code = embedded.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = embedded.charCodeAt(i + 1);
        expect(next >= 0xdc00 && next <= 0xdfff).toBe(true);
        i++;
      } else {
        expect(code < 0xdc00 || code > 0xdfff).toBe(true);
      }
    }
  });
});
