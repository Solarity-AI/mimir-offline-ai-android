import type {
  ApiCompletionParams,
  CompletionStreamData,
} from '../../utils/completionTypes';
import {
  EngineLoadSupersededError,
  EngineNotLoadedError,
  type EngineLoadParams,
  type EngineLoadProgress,
  type InferenceEngine,
} from './types';

const ENGINE_ID = 'llama.cpp-worker';

export class EngineProcessCrashedError extends Error {
  constructor() {
    super('The inference worker stopped. Reload the model to try again.');
    this.name = 'EngineProcessCrashedError';
  }
}

/**
 * One binding per model. The Android bridge must signal binder death or
 * disconnection even when a pending call will never return. Unload resolves
 * only after native resources and the binding have been released.
 */
type Worker = Pick<
  InferenceEngine,
  'load' | 'complete' | 'tokenize' | 'stop' | 'unload'
>;
export type BindEngineWorker = (disconnected: () => void) => Worker;

class Session {
  private readonly pending = new Set<(error: Error) => void>();
  private readonly worker: Worker;
  private dead = false;

  constructor(bind: BindEngineWorker, onCrash: () => void) {
    this.worker = bind(() => {
      if (this.dead) return;
      this.close(new EngineProcessCrashedError());
      onCrash();
    });
  }

  private close(error: Error) {
    this.dead = true;
    for (const reject of this.pending) reject(error);
    this.pending.clear();
  }

  get alive() {
    return !this.dead;
  }

  // Remove the disconnect handler for each settled call. A single long-lived
  // Promise.race against a death promise would keep every turn in memory.
  call<T>(
    invoke: (worker: Worker, active: () => boolean) => Promise<T>,
  ): Promise<T> {
    if (this.dead) return Promise.reject(new EngineProcessCrashedError());
    return new Promise<T>((resolve, reject) => {
      this.pending.add(reject);
      const active = () => this.pending.has(reject);
      try {
        invoke(this.worker, active).then(
          value => {
            if (this.pending.delete(reject)) resolve(value);
          },
          error => {
            if (this.pending.delete(reject)) reject(error);
          },
        );
      } catch (error) {
        this.pending.delete(reject);
        reject(error);
      }
    });
  }

  async release() {
    if (this.dead) return;
    try {
      await this.call(worker => worker.unload());
    } catch (error) {
      // A dead process cannot retain model memory. For ordinary failures
      // keep the binding so the next lifecycle operation retries release.
      if (!this.dead) throw error;
    }
    this.close(new EngineNotLoadedError(ENGINE_ID));
  }
}

/** Transport-independent side of the optional Android worker, not the default engine. */
export class OutOfProcessLlamaEngine implements InferenceEngine {
  readonly id = ENGINE_ID;
  readonly capabilities = {
    streaming: true,
    tokenize: true,
    embeddings: false,
    multimodal: false,
    toolCalls: false,
    speculativeDecoding: false,
  };

  private session?: Session;
  private loaded = false;
  private epoch = 0;
  private queue = Promise.resolve();

  constructor(
    private readonly bind: BindEngineWorker,
    private readonly onCrash: () => void,
  ) {}

  isLoaded() {
    return this.loaded && this.session?.alive === true;
  }

  private current() {
    if (!this.session || !this.isLoaded())
      throw new EngineNotLoadedError(this.id);
    return this.session;
  }

  private replace(next?: (epoch: number) => Promise<void>) {
    this.loaded = false;
    const epoch = ++this.epoch;
    const run = this.queue.then(async () => {
      await this.session?.release();
      this.session = undefined;
      if (!next) return;
      if (epoch !== this.epoch) throw new EngineLoadSupersededError(this.id);
      await next(epoch);
    });
    this.queue = run.catch(() => {});
    return run;
  }

  load(params: EngineLoadParams, onProgress?: EngineLoadProgress) {
    return this.replace(async epoch => {
      const session = new Session(this.bind, this.onCrash);
      this.session = session;
      try {
        await session.call((worker, active) =>
          worker.load(
            params,
            onProgress
              ? progress => {
                  if (active() && epoch === this.epoch) onProgress(progress);
                }
              : undefined,
          ),
        );
        if (!session.alive) throw new EngineProcessCrashedError();
        if (epoch !== this.epoch) throw new EngineLoadSupersededError(this.id);
        this.loaded = true;
      } catch (error) {
        await session.release();
        this.session = undefined;
        throw error;
      }
    });
  }

  async complete(
    params: ApiCompletionParams,
    onToken?: (data: CompletionStreamData) => void,
  ) {
    const session = this.current();
    return session.call((worker, active) =>
      worker.complete(
        params,
        onToken
          ? data => {
              if (active() && this.loaded && this.session === session)
                onToken(data);
            }
          : undefined,
      ),
    );
  }

  async stop() {
    if (this.isLoaded()) await this.current().call(worker => worker.stop());
  }

  async tokenize(text: string) {
    return this.current().call(worker => worker.tokenize(text));
  }

  unload() {
    return this.replace();
  }
}
