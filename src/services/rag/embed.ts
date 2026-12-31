import {initLlama, type ContextParams, type LlamaContext} from 'llama.rn';
import {makeObservable, observable, runInAction} from 'mobx';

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
  /** Without the special tokens that `embedding` adds. */
  tokenize(text: string): Promise<{tokens: ArrayLike<number>}>;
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

function requireMemory(
  {id}: EmbeddingModelCandidate,
  check: MemoryCheck,
  allowTight = false,
) {
  if (
    check.kind === 'checked' &&
    (check.status === 'wont_fit' || (check.status === 'tight' && !allowTight))
  ) {
    throw new EmbeddingMemoryError(
      `Embedding model ${id} exceeds available memory budget (${check.status})`,
      check,
    );
  }
}

export interface EmbeddedText {
  vector: Float32Array;
  /** With the start and the end token. */
  tokenCount: number;
}

/** The start and the end token, for example `[CLS]` and `[SEP]`. */
const SPECIAL_TOKENS = 2;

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

/** Next to the chat model, the voice and the speech recognition model. */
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
  private maxTokens = 0;
  private loadEpoch = 0;
  private readonly initContext: (
    params: ContextParams,
  ) => Promise<EmbeddingContextLike>;
  private readonly checkMemory: (embedBytes: number) => Promise<MemoryCheck>;

  constructor(deps: EmbedderDeps = {}) {
    makeObservable<LocalEmbedder, 'activeRuntimeBytes'>(this, {
      activeRuntimeBytes: observable,
    });
    this.initContext = deps.initContext ?? defaultInitContext;
    this.checkMemory = deps.checkMemory ?? defaultCheckMemory;
  }

  get isLoaded(): boolean {
    return this.context !== null;
  }

  /** A tracked read inside a reaction. */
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
      // The memory check does not know the loaded search model: count it.
      const check = await this.checkMemory(runtimeBytes);
      // A question loaded it in tight memory: an import would keep it there,
      // and wont_fit is refused even when allowTight is true.
      requireMemory(candidate, check, options.allowTight);
      return check;
    }
    if (this.context) {
      await this.release();
    }

    const epoch = ++this.loadEpoch;

    const memCheck = await this.checkMemory(runtimeBytes);
    if (epoch !== this.loadEpoch) {
      return memCheck;
    }
    requireMemory(candidate, memCheck, options.allowTight);

    const maxTokens = options.nCtx ?? candidate.maxTokens;
    const ctx = await this.initContext({
      model: options.modelPath,
      embedding: true,
      n_ctx: maxTokens,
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
    runInAction(() => {
      this.activeRuntimeBytes = runtimeBytes;
    });
    this.maxTokens = maxTokens;
    return memCheck;
  }

  /** A question that is too long for the model counts up to where it fits. */
  async embedQuery(text: string): Promise<Float32Array> {
    const prefix = this.candidate?.queryPrefix ?? '';
    let question = text;
    let excess = await this.excessOf(prefix + question);
    while (excess > 1 && question !== '') {
      let cut = Math.floor(question.length / excess);
      if (
        cut > 0 &&
        cut < question.length &&
        question.charCodeAt(cut - 1) >= 0xd800 &&
        question.charCodeAt(cut - 1) <= 0xdbff &&
        question.charCodeAt(cut) >= 0xdc00 &&
        question.charCodeAt(cut) <= 0xdfff
      ) {
        cut -= 1;
      }
      question = question.slice(0, cut);
      excess = await this.excessOf(prefix + question);
    }
    return this.embed(prefix + question);
  }

  /** Null when the text is too long for the model: cut it and try again. */
  async embedPassage(text: string): Promise<Float32Array | null> {
    const input = (this.candidate?.passagePrefix ?? '') + text;
    return (await this.excessOf(input)) > 1 ? null : this.embed(input);
  }

  /**
   * The vector of a text as it is, without the prefix for a question or a
   * passage. Null when the text is too long for the model.
   */
  async embedText(text: string): Promise<EmbeddedText | null> {
    const count = await this.countTokens(text);
    return this.excess(count) > 1
      ? null
      : {vector: await this.embed(text), tokenCount: count + SPECIAL_TOKENS};
  }

  async release(): Promise<void> {
    this.loadEpoch += 1;
    const ctx = this.context;
    this.context = null;
    this.candidate = null;
    this.loadedPath = null;
    runInAction(() => {
      this.activeRuntimeBytes = 0;
    });
    this.maxTokens = 0;
    if (ctx) {
      await ctx.release();
    }
  }

  /**
   * How many times over the limit an input is; up to 1 fits. The engine gives
   * no error for a longer one: it drops the start of it, or returns the vector
   * of the text before.
   */
  private async excessOf(input: string): Promise<number> {
    return this.excess(await this.countTokens(input));
  }

  private excess(tokenCount: number): number {
    // The engine wants 1 place more than the input has tokens.
    return tokenCount / (this.maxTokens - SPECIAL_TOKENS - 1);
  }

  private async countTokens(input: string): Promise<number> {
    const {tokens} = await this.loadedContext().tokenize(input);
    return tokens.length;
  }

  private async embed(input: string): Promise<Float32Array> {
    const {embedding} = await this.loadedContext().embedding(input);
    return normalizeVector(embedding);
  }

  private loadedContext(): EmbeddingContextLike {
    if (!this.context) {
      throw new Error('Embedding context is not loaded');
    }
    return this.context;
  }
}
