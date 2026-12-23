import type {ContextParams} from 'llama.rn';

import type {
  ApiCompletionParams,
  CompletionResult,
  CompletionStreamData,
} from '../../utils/completionTypes';

export interface EngineCapabilities {
  readonly streaming: boolean;
  readonly tokenize: boolean;
  readonly embeddings: boolean;
  readonly multimodal: boolean;
  readonly toolCalls: boolean;
  readonly speculativeDecoding: boolean;
}

export type EngineLoadParams = ContextParams;

/** Load progress in percent, 0 to 100. */
export type EngineLoadProgress = (progress: number) => void;

export interface EngineTokenizeResult {
  tokens: number[];
}

export interface EngineEmbedResult {
  embedding: number[];
}

/** One on-device engine that holds at most one loaded model. */
export interface InferenceEngine {
  readonly id: string;
  readonly capabilities: EngineCapabilities;
  isLoaded(): boolean;
  /**
   * Replaces any loaded model. Rejects with EngineLoadSupersededError when a
   * later `load` or `unload` overtakes it; nothing it loaded stays in memory.
   */
  load(
    params: EngineLoadParams,
    onProgress?: EngineLoadProgress,
  ): Promise<void>;
  complete(
    params: ApiCompletionParams,
    onToken?: (data: CompletionStreamData) => void,
  ): Promise<CompletionResult>;
  /** Does nothing when no model is loaded. */
  stop(): Promise<void>;
  tokenize(text: string): Promise<EngineTokenizeResult>;
  embed?(text: string): Promise<EngineEmbedResult>;
  /**
   * Safe to call repeatedly. Resolves once the memory is free, also when a load
   * was still running. End a running completion first.
   */
  unload(): Promise<void>;
}

export class EngineNotLoadedError extends Error {
  constructor(engineId: string) {
    super(`No model is loaded in the ${engineId} engine`);
    this.name = 'EngineNotLoadedError';
  }
}

export class EngineLoadSupersededError extends Error {
  constructor(engineId: string) {
    super(`A later request replaced this load in the ${engineId} engine`);
    this.name = 'EngineLoadSupersededError';
  }
}
