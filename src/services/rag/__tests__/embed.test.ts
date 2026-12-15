import {check, need} from '../../memory';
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

    const [p1, p2] = await embedder.embedPassages(['chunk one', 'chunk two']);
    expect(ctx.embedding).toHaveBeenCalledWith('passage: chunk one');
    expect(ctx.embedding).toHaveBeenCalledWith('passage: chunk two');
    expect(p1).toBeInstanceOf(Float32Array);
    expect(p2).toBeInstanceOf(Float32Array);

    await embedder.release();
    expect(ctx.release).toHaveBeenCalledTimes(1);
    expect(embedder.isLoaded).toBe(false);
    expect(embedder.residentBytes).toBe(0);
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
});
