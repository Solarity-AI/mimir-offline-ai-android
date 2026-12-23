import {initLlama, type LlamaContext} from 'llama.rn';

import {LocalCompletionEngine} from '../../api/completionEngines';
import type {
  ApiCompletionParams,
  CompletionResult,
  CompletionStreamData,
} from '../../utils/completionTypes';
import {
  EngineLoadSupersededError,
  EngineNotLoadedError,
  type EngineCapabilities,
  type EngineEmbedResult,
  type EngineLoadParams,
  type EngineLoadProgress,
  type EngineTokenizeResult,
  type InferenceEngine,
} from './types';

export interface LlamaCppEngineDeps {
  initLlama?: typeof initLlama;
}

export class LlamaCppEngine implements InferenceEngine {
  readonly id = 'llama.cpp';
  readonly capabilities: EngineCapabilities = {
    streaming: true,
    tokenize: true,
    embeddings: true,
    multimodal: true,
    toolCalls: true,
    speculativeDecoding: true,
  };

  private readonly init: typeof initLlama;
  private context: LlamaContext | null = null;
  /** Contexts no caller can reach any more, whose memory is not yet free. */
  private retired: LlamaContext[] = [];
  /** Raised by every load and unload, so an overtaken load can tell. */
  private epoch = 0;
  /** Native loads and releases run one at a time, in call order. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: LlamaCppEngineDeps = {}) {
    this.init = deps.initLlama ?? initLlama;
  }

  isLoaded(): boolean {
    return this.context !== null;
  }

  /**
   * For callers not yet moved to InferenceEngine, such as getFormattedChat.
   * The engine still owns the context: never release it.
   */
  getNativeContext(): LlamaContext | null {
    return this.context;
  }

  load(
    params: EngineLoadParams,
    onProgress?: EngineLoadProgress,
  ): Promise<void> {
    const epoch = this.retireCurrent();
    return this.enqueue(async () => {
      await this.freeRetired();
      this.assertCurrent(epoch);
      const context = await this.init(params, onProgress);
      if (epoch !== this.epoch) {
        this.retired.push(context);
        await this.freeRetired();
      }
      this.assertCurrent(epoch);
      this.context = context;
    });
  }

  async complete(
    params: ApiCompletionParams,
    onToken?: (data: CompletionStreamData) => void,
  ): Promise<CompletionResult> {
    return new LocalCompletionEngine(this.requireContext()).completion(
      params,
      onToken,
    );
  }

  async stop(): Promise<void> {
    await this.context?.stopCompletion();
  }

  async tokenize(text: string): Promise<EngineTokenizeResult> {
    const {tokens} = await this.requireContext().tokenize(text);
    return {tokens};
  }

  async embed(text: string): Promise<EngineEmbedResult> {
    const {embedding} = await this.requireContext().embedding(text);
    return {embedding};
  }

  unload(): Promise<void> {
    this.retireCurrent();
    return this.enqueue(() => this.freeRetired());
  }

  private requireContext(): LlamaContext {
    if (!this.context) {
      throw new EngineNotLoadedError(this.id);
    }
    return this.context;
  }

  private assertCurrent(epoch: number) {
    if (epoch !== this.epoch) {
      throw new EngineLoadSupersededError(this.id);
    }
  }

  private retireCurrent(): number {
    if (this.context) {
      this.retired.push(this.context);
      this.context = null;
    }
    this.epoch += 1;
    return this.epoch;
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const run = this.queue.then(operation);
    this.queue = run.catch(() => {});
    return run;
  }

  /**
   * A context whose release rejects stays listed, so the next load or unload
   * retries it before any new allocation.
   */
  private async freeRetired(): Promise<void> {
    while (this.retired.length > 0) {
      const context = this.retired[0];
      try {
        if (await context.isMultimodalEnabled()) {
          await context.releaseMultimodal();
        }
      } catch (error) {
        console.warn('[LlamaCppEngine] multimodal release failed', error);
      }
      await context.release();
      this.retired.shift();
    }
  }
}
