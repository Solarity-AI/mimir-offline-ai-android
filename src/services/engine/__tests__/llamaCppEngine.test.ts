import {initLlama} from 'llama.rn';

import {
  EngineLoadSupersededError,
  EngineNotLoadedError,
  LlamaCppEngine,
  type InferenceEngine,
} from '..';

const PARAMS = {model: '/models/a.gguf', n_ctx: 2048, n_gpu_layers: 0};

const fakeContext = () => ({
  completion: jest.fn(),
  stopCompletion: jest.fn().mockResolvedValue(undefined),
  tokenize: jest.fn(),
  embedding: jest.fn(),
  isMultimodalEnabled: jest.fn().mockResolvedValue(false),
  releaseMultimodal: jest.fn().mockResolvedValue(undefined),
  release: jest.fn().mockResolvedValue(undefined),
});

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(res => {
    resolve = res;
  });
  return {promise, resolve};
};

const flush = () => new Promise<void>(resolve => setImmediate(resolve));

const setup = () => {
  const init = jest.fn();
  const engine = new LlamaCppEngine({initLlama: init as typeof initLlama});
  return {init, engine};
};

const loaded = async () => {
  const {init, engine} = setup();
  const context = fakeContext();
  init.mockResolvedValueOnce(context);
  await engine.load(PARAMS);
  return {init, engine, context};
};

describe('LlamaCppEngine', () => {
  describe('load', () => {
    it('hands the exact params and progress callback to initLlama', async () => {
      const {init, engine} = setup();
      const context = fakeContext();
      init.mockResolvedValueOnce(context);
      const onProgress = jest.fn();

      expect(engine.isLoaded()).toBe(false);
      expect(engine.getNativeContext()).toBeNull();
      await engine.load(PARAMS, onProgress);

      expect(init).toHaveBeenCalledTimes(1);
      expect(init.mock.calls[0][0]).toBe(PARAMS);
      expect(init.mock.calls[0][1]).toBe(onProgress);
      expect(engine.isLoaded()).toBe(true);
      expect(engine.getNativeContext()).toBe(context);
    });

    it('uses the llama.rn binding by default', async () => {
      (initLlama as jest.Mock).mockResolvedValueOnce(fakeContext());
      const engine = new LlamaCppEngine();
      await engine.load(PARAMS);
      expect(initLlama).toHaveBeenCalledWith(PARAMS, undefined);
      expect(engine.isLoaded()).toBe(true);
    });

    it('names itself and what it can do', () => {
      const engine: InferenceEngine = setup().engine;
      expect(engine.id).toBe('llama.cpp');
      expect(engine.capabilities).toEqual({
        streaming: true,
        tokenize: true,
        embeddings: true,
        multimodal: true,
        toolCalls: true,
        speculativeDecoding: true,
      });
    });

    it('passes an init error through and can load again', async () => {
      const {init, engine} = setup();
      const failure = new Error('Failed to load model');
      init.mockRejectedValueOnce(failure);
      await expect(engine.load(PARAMS)).rejects.toBe(failure);
      expect(engine.isLoaded()).toBe(false);

      init.mockResolvedValueOnce(fakeContext());
      await engine.load(PARAMS);
      expect(engine.isLoaded()).toBe(true);
    });

    it('frees the loaded model before it allocates the next', async () => {
      const {init, engine, context} = await loaded();
      const released = deferred<void>();
      context.release.mockReturnValueOnce(released.promise);
      const next = fakeContext();
      init.mockResolvedValueOnce(next);

      const load = engine.load({...PARAMS, model: '/models/b.gguf'});
      await flush();
      expect(context.release).toHaveBeenCalledTimes(1);
      expect(init).toHaveBeenCalledTimes(1);

      released.resolve();
      await load;
      expect(init).toHaveBeenCalledTimes(2);
      expect(engine.getNativeContext()).toBe(next);
    });

    it('keeps only the last of 2 overlapping loads', async () => {
      const {init, engine} = setup();
      const firstInit = deferred<ReturnType<typeof fakeContext>>();
      const first = fakeContext();
      const second = fakeContext();
      init.mockReturnValueOnce(firstInit.promise);
      init.mockResolvedValueOnce(second);

      const firstLoad = engine.load(PARAMS);
      const firstOutcome = expect(firstLoad).rejects.toBeInstanceOf(
        EngineLoadSupersededError,
      );
      await flush();
      const secondLoad = engine.load(PARAMS);
      await flush();
      expect(init).toHaveBeenCalledTimes(1);

      firstInit.resolve(first);
      await firstOutcome;
      await secondLoad;
      expect(first.release).toHaveBeenCalledTimes(1);
      expect(first.release.mock.invocationCallOrder[0]).toBeLessThan(
        init.mock.invocationCallOrder[1],
      );
      expect(second.release).not.toHaveBeenCalled();
      expect(engine.getNativeContext()).toBe(second);
    });
  });

  describe('complete', () => {
    it('streams every field of a token', async () => {
      const {engine, context} = await loaded();
      const data = {
        token: 'tok',
        content: 'con',
        reasoning_content: 'why',
        tool_calls: [
          {type: 'function', function: {name: 'time', arguments: '{}'}},
        ],
        accumulated_text: 'all',
      };
      context.completion.mockImplementationOnce(async (_params, onData) => {
        onData({...data, completion_probabilities: []});
        return {text: 'all', content: 'con'};
      });
      const onToken = jest.fn();
      const params = {messages: [{role: 'user', content: 'Hi'}]};

      await engine.complete(params, onToken);

      expect(context.completion.mock.calls[0][0]).toBe(params);
      expect(onToken.mock.calls).toEqual([[data]]);
    });

    it('keeps every result field and only finite timings', async () => {
      const {engine, context} = await loaded();
      const result = {
        text: 'text',
        content: 'content',
        reasoning_content: 'why',
        tool_calls: [],
        tokens_predicted: 10,
        tokens_evaluated: 4,
        draft_tokens: 12,
        draft_tokens_accepted: 9,
        truncated: true,
        stopped_eos: false,
        stopped_limit: 1,
        stopped_word: 'END',
        stopping_word: 'END',
        context_full: true,
        interrupted: true,
      };
      context.completion.mockResolvedValueOnce({
        ...result,
        tokens_cached: 3,
        timings: {prompt_n: 4, predicted_ms: 35.2, predicted_per_second: NaN},
      });

      await expect(engine.complete({prompt: 'Hi'})).resolves.toEqual({
        ...result,
        timings: {prompt_n: 4, predicted_ms: 35.2},
      });
      expect(context.completion).toHaveBeenCalledWith(
        {prompt: 'Hi'},
        undefined,
      );
    });

    it('passes a native error through', async () => {
      const {engine, context} = await loaded();
      const failure = new Error('Context is busy');
      context.completion.mockRejectedValueOnce(failure);
      await expect(engine.complete({prompt: 'Hi'})).rejects.toBe(failure);
    });
  });

  it('forwards tokenize and embed', async () => {
    const {engine, context} = await loaded();
    context.tokenize.mockResolvedValueOnce({tokens: [1, 2], has_media: false});
    context.embedding.mockResolvedValueOnce({embedding: [0.5, -0.5]});

    await expect(engine.tokenize('a b')).resolves.toEqual({tokens: [1, 2]});
    await expect(engine.embed('a b')).resolves.toEqual({
      embedding: [0.5, -0.5],
    });
    expect(context.tokenize).toHaveBeenCalledWith('a b');
    expect(context.embedding).toHaveBeenCalledWith('a b');
  });

  it('stops a loaded model', async () => {
    const {engine, context} = await loaded();
    await engine.stop();
    expect(context.stopCompletion).toHaveBeenCalledTimes(1);
  });

  it('without a model, refuses work and ignores stop and unload', async () => {
    const {engine, context} = await loaded();
    await engine.unload();
    for (const target of [setup().engine, engine]) {
      await expect(target.complete({prompt: 'Hi'})).rejects.toBeInstanceOf(
        EngineNotLoadedError,
      );
      await expect(target.tokenize('a')).rejects.toBeInstanceOf(
        EngineNotLoadedError,
      );
      await expect(target.embed('a')).rejects.toBeInstanceOf(
        EngineNotLoadedError,
      );
      await expect(target.stop()).resolves.toBeUndefined();
      await expect(target.unload()).resolves.toBeUndefined();
    }
    expect(context.stopCompletion).not.toHaveBeenCalled();
    expect(context.release).toHaveBeenCalledTimes(1);
  });

  describe('unload', () => {
    it('releases once when called twice at the same time', async () => {
      const {engine, context} = await loaded();
      const both = Promise.all([engine.unload(), engine.unload()]);
      expect(engine.isLoaded()).toBe(false);
      await both;
      expect(context.release).toHaveBeenCalledTimes(1);
      expect(context.releaseMultimodal).not.toHaveBeenCalled();
    });

    it('releases active multimodal support before the context', async () => {
      const {engine, context} = await loaded();
      context.isMultimodalEnabled.mockResolvedValueOnce(true);
      await engine.unload();
      expect(context.releaseMultimodal).toHaveBeenCalledTimes(1);
      expect(
        context.releaseMultimodal.mock.invocationCallOrder[0],
      ).toBeLessThan(context.release.mock.invocationCallOrder[0]);
    });

    it('still releases the context when the multimodal release fails', async () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const {engine, context} = await loaded();
      context.isMultimodalEnabled.mockResolvedValueOnce(true);
      context.releaseMultimodal.mockRejectedValueOnce(new Error('busy'));
      await engine.unload();
      expect(context.release).toHaveBeenCalledTimes(1);
      warn.mockRestore();
    });

    it('frees a context whose load was still running', async () => {
      const {init, engine} = setup();
      const pending = deferred<ReturnType<typeof fakeContext>>();
      const context = fakeContext();
      init.mockReturnValueOnce(pending.promise);

      const outcome = expect(engine.load(PARAMS)).rejects.toBeInstanceOf(
        EngineLoadSupersededError,
      );
      await flush();
      const unload = engine.unload();
      pending.resolve(context);
      await outcome;
      await unload;

      expect(context.release).toHaveBeenCalledTimes(1);
      expect(engine.isLoaded()).toBe(false);
    });

    it('never starts a load that was unloaded before it began', async () => {
      const {init, engine} = setup();
      const outcome = expect(engine.load(PARAMS)).rejects.toBeInstanceOf(
        EngineLoadSupersededError,
      );
      await engine.unload();
      await outcome;
      expect(init).not.toHaveBeenCalled();
    });

    it('retries a failed release before the next allocation', async () => {
      const {init, engine, context} = await loaded();
      const failure = new Error('release failed');
      context.release.mockRejectedValueOnce(failure);
      await expect(engine.unload()).rejects.toBe(failure);
      expect(engine.isLoaded()).toBe(false);

      context.release.mockRejectedValueOnce(failure);
      await expect(engine.load(PARAMS)).rejects.toBe(failure);
      expect(init).toHaveBeenCalledTimes(1);

      init.mockResolvedValueOnce(fakeContext());
      await engine.load(PARAMS);
      expect(context.release).toHaveBeenCalledTimes(3);
      expect(engine.isLoaded()).toBe(true);
    });
  });
});
