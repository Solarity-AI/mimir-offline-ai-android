import {initLlama, type ContextParams, type LlamaContext} from 'llama.rn';

import {checkNow, residentNow, withAdded} from '../memory';
import type {MemoryCheck} from '../memory';

export type EmbeddingModelId = 'bge-small-en-v1.5' | 'multilingual-e5-small';

export interface EmbeddingModelCandidate {
  id: EmbeddingModelId;
  label: string;
  dimensions: number;
  maxTokens: number;
  /** Conservative runtime RAM estimate (weights + embedding context scratch). */
  runtimeBytes: number;
  /** Optional prefix prepended when embedding search queries. */
  queryPrefix: string;
  /** Optional prefix prepended when embedding document passages. */
  passagePrefix: string;
  recommendedFileName: string;
}

export const EMBEDDING_MODEL_CANDIDATES: Readonly<
  Record<EmbeddingModelId, EmbeddingModelCandidate>
> = {
  'bge-small-en-v1.5': {
    id: 'bge-small-en-v1.5',
    label: 'BGE Small EN v1.5 (GGUF)',
    dimensions: 384,
    maxTokens: 512,
    runtimeBytes: 140 * 1024 * 1024,
    queryPrefix: 'Represent this sentence for searching relevant passages: ',
    passagePrefix: '',
    recommendedFileName: 'bge-small-en-v1.5-q8_0.gguf',
  },
  'multilingual-e5-small': {
    id: 'multilingual-e5-small',
    label: 'Multilingual E5 Small (GGUF)',
    dimensions: 384,
    maxTokens: 512,
    runtimeBytes: 240 * 1024 * 1024,
    queryPrefix: 'query: ',
    passagePrefix: 'passage: ',
    recommendedFileName: 'multilingual-e5-small-q8_0.gguf',
  },
};

export interface EmbeddingContextLike {
  embedding(text: string): Promise<{embedding: number[]}>;
  release(): Promise<void>;
}

export interface EmbedderDeps {
  initContext?: (params: ContextParams) => Promise<EmbeddingContextLike>;
  checkMemory?: (embedBytes: number) => Promise<MemoryCheck>;
}

export interface EmbedderLoadOptions {
  modelPath: string;
  candidateId?: EmbeddingModelId;
  /** Override runtime memory estimate in bytes (defaults to candidate estimate). */
  runtimeBytes?: number;
  nCtx?: number;
  nThreads?: number;
  /** Allow loading when memory check returns 'tight' (still refuses 'wont_fit'). */
  allowTight?: boolean;
}

export class EmbeddingMemoryError extends Error {
  readonly check: MemoryCheck;
  constructor(message: string, check: MemoryCheck) {
    super(message);
    this.name = 'EmbeddingMemoryError';
    this.check = check;
  }
}

/** L2-normalizes a vector into a compact Float32Array for cosine search. */
export function normalizeVector(values: ArrayLike<number>): Float32Array {
  const out = new Float32Array(values.length);
  let maxAbs = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i] ?? 0;
    if (!Number.isFinite(v)) {
      return out;
    }
    const abs = Math.abs(v);
    if (abs > maxAbs) {
      maxAbs = abs;
    }
  }
  if (maxAbs === 0) {
    return out;
  }
  let scaledNormSq = 0;
  for (let i = 0; i < values.length; i++) {
    const scaled = (values[i] ?? 0) / maxAbs;
    scaledNormSq += scaled * scaled;
  }
  const scaledNorm = Math.sqrt(scaledNormSq);
  if (scaledNorm === 0 || !Number.isFinite(scaledNorm)) {
    return out;
  }
  for (let i = 0; i < values.length; i++) {
    out[i] = (values[i] ?? 0) / maxAbs / scaledNorm;
  }
  return out;
}

const defaultInitContext = (
  params: ContextParams,
): Promise<EmbeddingContextLike> => initLlama(params) as Promise<LlamaContext>;

const defaultCheckMemory = (embedBytes: number): Promise<MemoryCheck> =>
  checkNow(withAdded(residentNow(), {embedBytes}), 'load');

/**
 * Manages a single on-device llama.rn embedding context, gated by the memory
 * planner before native initialization so embedding models cannot push a
 * loaded chat model into OOM.
 */
export class LocalEmbedder {
  private context: EmbeddingContextLike | null = null;
  private candidate: EmbeddingModelCandidate | null = null;
  private loadedPath: string | null = null;
  private activeRuntimeBytes = 0;
  private loadEpoch = 0;
  private readonly initContext: (
    params: ContextParams,
  ) => Promise<EmbeddingContextLike>;
  private readonly checkMemory: (embedBytes: number) => Promise<MemoryCheck>;

  constructor(deps: EmbedderDeps = {}) {
    this.initContext = deps.initContext ?? defaultInitContext;
    this.checkMemory = deps.checkMemory ?? defaultCheckMemory;
  }

  get isLoaded(): boolean {
    return this.context !== null;
  }

  get residentBytes(): number {
    return this.activeRuntimeBytes;
  }

  get activeCandidate(): EmbeddingModelCandidate | null {
    return this.candidate;
  }

  async load(options: EmbedderLoadOptions): Promise<MemoryCheck> {
    const candidate =
      EMBEDDING_MODEL_CANDIDATES[options.candidateId ?? 'bge-small-en-v1.5'];
    const runtimeBytes = options.runtimeBytes ?? candidate.runtimeBytes;

    if (
      this.context &&
      this.loadedPath === options.modelPath &&
      this.candidate?.id === candidate.id
    ) {
      return this.checkMemory(0);
    }
    if (this.context) {
      await this.release();
    }

    const epoch = ++this.loadEpoch;

    const memCheck = await this.checkMemory(runtimeBytes);
    if (epoch !== this.loadEpoch) {
      return memCheck;
    }
    if (
      memCheck.kind === 'checked' &&
      (memCheck.status === 'wont_fit' ||
        (memCheck.status === 'tight' && !options.allowTight))
    ) {
      throw new EmbeddingMemoryError(
        `Embedding model ${candidate.id} exceeds available memory budget (${memCheck.status})`,
        memCheck,
      );
    }

    const ctx = await this.initContext({
      model: options.modelPath,
      embedding: true,
      n_ctx: options.nCtx ?? candidate.maxTokens,
      n_gpu_layers: 0,
      use_mlock: false,
      ...(options.nThreads !== undefined ? {n_threads: options.nThreads} : {}),
    });

    if (epoch !== this.loadEpoch) {
      await ctx.release();
      return memCheck;
    }

    this.context = ctx;
    this.candidate = candidate;
    this.loadedPath = options.modelPath;
    this.activeRuntimeBytes = runtimeBytes;
    return memCheck;
  }

  async embedQuery(text: string): Promise<Float32Array> {
    return this.embedWithPrefix(text, this.candidate?.queryPrefix ?? '');
  }

  async embedPassage(text: string): Promise<Float32Array> {
    return this.embedWithPrefix(text, this.candidate?.passagePrefix ?? '');
  }

  async embedPassages(texts: readonly string[]): Promise<Float32Array[]> {
    const vectors: Float32Array[] = [];
    for (const text of texts) {
      vectors.push(await this.embedPassage(text));
    }
    return vectors;
  }

  async release(): Promise<void> {
    this.loadEpoch += 1;
    const ctx = this.context;
    this.context = null;
    this.candidate = null;
    this.loadedPath = null;
    this.activeRuntimeBytes = 0;
    if (ctx) {
      await ctx.release();
    }
  }

  private async embedWithPrefix(
    text: string,
    prefix: string,
  ): Promise<Float32Array> {
    if (!this.context) {
      throw new Error('Embedding context is not loaded');
    }
    const input = prefix ? `${prefix}${text}` : text;
    const {embedding} = await this.context.embedding(input);
    return normalizeVector(embedding);
  }
}
