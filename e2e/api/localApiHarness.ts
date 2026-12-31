/**
 * Serves the app's real local API connection code
 * (src/services/localApiServer) on a Node TCP server with a stub model.
 *
 * Only the modules that need React Native are replaced: the store, the
 * completion engines and the search model. HTTP parsing, routing, auth, validation, the wire format
 * and the generation queue are the app's own code.
 */

import {once} from 'node:events';
import net from 'node:net';
import type {AddressInfo} from 'node:net';
import path from 'node:path';

import {GenerationSlot} from '../../src/store/generationLease';
import type {
  CompletionEngine,
  CompletionResult,
} from '../../src/utils/completionTypes';

const SRC = path.resolve(__dirname, '../../src');

export const STUB_MODEL_ID = 'stub-model';
export const STUB_API_KEY = 'stub-key';
export const STUB_CHUNKS = ['Hello', ' from', ' Mimir ✓'];
export const STUB_USAGE = {prompt: 7, completion: 3};
export const STUB_EMBEDDING_MODEL_ID = 'stub-search-model';
export const STUB_EMBEDDING_TOKENS = 4;
/** Exact as float32, so they survive the base64 form unchanged. */
export const STUB_VECTOR = [0.5, -0.25, 0];

// Declared here, not imported: the connection module's types reach the whole
// app store, which this package's typecheck cannot compile.
interface ConnectionModule {
  MAX_ADMITTED_REQUESTS: number;
  QUEUE_RETRY_AFTER_SECONDS: number;
  handleConnection(
    socket: net.Socket,
    ctx: {
      openConnections: Set<{destroy(): void}>;
      webAppsEnabled: boolean;
      getApiKey(): string | undefined;
      getServedModelId(): string | undefined;
      listenerStartedAt: number;
      admit(): boolean;
      release(): void;
    },
  ): void;
}

/** Makes later `require` calls for an app module return `exports`. */
function replaceModule(modulePath: string, exports: object): void {
  const id = require.resolve(path.join(SRC, modulePath));
  const replacement = new (
    module.constructor as new (id: string) => NodeModule
  )(id);
  replacement.filename = id;
  replacement.loaded = true;
  replacement.exports = exports;
  require.cache[id] = replacement;
}

class StubEngine implements CompletionEngine {
  private held: Promise<void> | undefined;
  private releaseHeld: (() => void) | undefined;

  hold(): void {
    this.held = new Promise(resolve => {
      this.releaseHeld = resolve;
    });
  }

  release(): void {
    this.releaseHeld?.();
    this.held = undefined;
    this.releaseHeld = undefined;
  }

  completion: CompletionEngine['completion'] = async (_params, onChunk) => {
    await this.held;
    let content = '';
    for (const chunk of STUB_CHUNKS) {
      content += chunk;
      onChunk?.({token: chunk, content});
      await new Promise(resolve => setImmediate(resolve));
    }
    return {
      text: content,
      content,
      tokens_evaluated: STUB_USAGE.prompt,
      tokens_predicted: STUB_USAGE.completion,
    } as CompletionResult;
  };

  stopCompletion = async () => this.release();
}

export interface LocalApiHarness {
  baseURL: string;
  apiKey: string;
  maxAdmitted: number;
  retryAfterSeconds: number;
  /** Completions started from now on wait for `releaseCompletions`. */
  holdCompletions(): void;
  releaseCompletions(): void;
  /** Resolves once `count` chat requests are in flight. */
  waitForAdmitted(count: number): Promise<void>;
  close(): Promise<void>;
}

export async function startLocalApiHarness(): Promise<LocalApiHarness> {
  const engine = new StubEngine();
  const slot = new GenerationSlot();
  replaceModule('api/completionEngines', {LocalCompletionEngine: StubEngine});
  replaceModule('store', {
    // No dictation runs here, so no request waits for it.
    asrStore: {decodingOnCpu: false},
    chatSessionStore: {newChatCompletionSettings: {}},
    defaultCompletionSettings: {},
    modelStore: {
      activeModel: {stopWords: []},
      activeModelId: STUB_MODEL_ID,
      acquireGeneration: () =>
        slot.acquire(
          async () => {},
          () => engine,
        ),
    },
  });
  replaceModule('services/rag', {
    documentIndexer: {
      embedTexts: async (texts: string[]) =>
        texts.map(() => ({
          vector: Float32Array.from(STUB_VECTOR),
          tokenCount: STUB_EMBEDDING_TOKENS,
        })),
    },
    EmbeddingMemoryError: class extends Error {},
    TextTooLongError: class extends Error {},
  });
  replaceModule('services/rag/searchModel', {
    getSearchModel: () => ({candidateId: STUB_EMBEDDING_MODEL_ID}),
    isSearchModelOnPhone: async () => true,
    searchModelDimensions: STUB_VECTOR.length,
  });
  const app: ConnectionModule = require(
    path.join(SRC, 'services/localApiServer/connection'),
  );

  const openConnections = new Set<{destroy(): void}>();
  let admitted = 0;
  let waiters: {count: number; resolve: () => void}[] = [];
  const ctx = {
    openConnections,
    webAppsEnabled: false,
    getApiKey: () => STUB_API_KEY,
    getServedModelId: () => STUB_MODEL_ID,
    listenerStartedAt: Math.floor(Date.now() / 1000),
    admit: () => {
      if (admitted >= app.MAX_ADMITTED_REQUESTS) {
        return false;
      }
      admitted += 1;
      waiters
        .filter(({count}) => admitted >= count)
        .forEach(({resolve}) => resolve());
      waiters = waiters.filter(({count}) => admitted < count);
      return true;
    },
    release: () => {
      admitted -= 1;
    },
  };

  // Half-open like the app's listener, so the server closes each connection.
  const server = net.createServer({allowHalfOpen: true}, socket =>
    app.handleConnection(socket, ctx),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const {port} = server.address() as AddressInfo;

  return {
    baseURL: `http://127.0.0.1:${port}/v1`,
    apiKey: STUB_API_KEY,
    maxAdmitted: app.MAX_ADMITTED_REQUESTS,
    retryAfterSeconds: app.QUEUE_RETRY_AFTER_SECONDS,
    holdCompletions: () => engine.hold(),
    releaseCompletions: () => engine.release(),
    waitForAdmitted: count =>
      admitted >= count
        ? Promise.resolve()
        : new Promise(resolve => waiters.push({count, resolve})),
    close: async () => {
      engine.release();
      const closed = once(server, 'close');
      server.close();
      [...openConnections].forEach(connection => connection.destroy());
      await closed;
    },
  };
}
