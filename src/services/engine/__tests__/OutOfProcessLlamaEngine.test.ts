import {EngineLoadSupersededError, EngineNotLoadedError} from '../types';
import {
  EngineProcessCrashedError,
  OutOfProcessLlamaEngine,
} from '../OutOfProcessLlamaEngine';

const params = {model: 'one.gguf', n_ctx: 2048};
const question = {prompt: 'Hello'};
const answer = {text: 'Hi', content: 'Hi'};
const flush = () => new Promise<void>(resolve => setImmediate(resolve));
const pending = () => new Promise<never>(() => {});

function setup() {
  const worker = {
    load: jest.fn().mockResolvedValue(undefined),
    complete: jest.fn().mockResolvedValue(answer),
    tokenize: jest.fn().mockResolvedValue({tokens: [2]}),
    stop: jest.fn().mockResolvedValue(undefined),
    unload: jest.fn().mockResolvedValue(undefined),
  };
  const deaths: (() => void)[] = [];
  const bind = jest.fn((onDeath: () => void) => {
    deaths.push(onDeath);
    return worker;
  });
  const crash = jest.fn();
  const engine = new OutOfProcessLlamaEngine(bind, crash);
  return {engine, worker, bind, deaths, crash};
}

describe('isolated engine sessions', () => {
  it('forwards load progress, completion, cancellation and tokens only while active', async () => {
    const {engine, worker} = setup();
    const progress = jest.fn();
    const stream = jest.fn();
    worker.load.mockImplementationOnce(async (_, notify) => notify(25));
    await engine.load(params, progress);
    expect(progress).toHaveBeenCalledWith(25);
    worker.load.mock.calls[0][1](90);
    expect(progress).toHaveBeenCalledTimes(1);
    expect(engine.isLoaded()).toBe(true);
    worker.complete.mockImplementationOnce(async (_, notify) => {
      notify({token: 'Hi'});
      await engine.stop();
      return answer;
    });
    await expect(engine.complete(question, stream)).resolves.toEqual(answer);
    expect(worker.stop).toHaveBeenCalledTimes(1);
    worker.complete.mock.calls[0][1]({token: 'late'});
    expect(stream.mock.calls).toEqual([[{token: 'Hi'}]]);
    await expect(engine.tokenize('Hi')).resolves.toEqual({tokens: [2]});
    await engine.unload();
    await engine.unload();
    await engine.stop();
    expect(worker.unload).toHaveBeenCalledTimes(1);
    expect(worker.stop).toHaveBeenCalledTimes(1);
    await expect(engine.complete(question)).rejects.toBeInstanceOf(
      EngineNotLoadedError,
    );
  });

  it('rejects a hung load on worker death and ignores stale disconnects after a reload', async () => {
    const {engine, worker, deaths, crash} = setup();
    worker.load.mockImplementationOnce(pending);
    const load = engine.load(params);
    await flush();
    deaths[0]();
    await expect(load).rejects.toBeInstanceOf(EngineProcessCrashedError);
    expect(engine.isLoaded()).toBe(false);
    await engine.load(params);
    deaths[0]();
    expect(engine.isLoaded()).toBe(true);
    expect(crash).toHaveBeenCalledTimes(1);
    expect(worker.unload).not.toHaveBeenCalled();
    await expect(engine.complete(question)).resolves.toEqual(answer);
  });

  it('rejects all pending calls on disconnect and drops late tokens', async () => {
    const {engine, worker, deaths, crash} = setup();
    await engine.load(params);
    worker.complete.mockImplementationOnce(pending);
    worker.tokenize.mockImplementationOnce(pending);
    const stream = jest.fn();
    const reply = engine.complete(question, stream);
    const tokens = engine.tokenize('Hi');
    deaths[0]();
    deaths[0]();
    worker.complete.mock.calls[0][1]({token: 'late'});
    expect(stream).not.toHaveBeenCalled();
    expect(engine.isLoaded()).toBe(false);
    expect(crash).toHaveBeenCalledTimes(1);
    await expect(reply).rejects.toBeInstanceOf(EngineProcessCrashedError);
    await expect(tokens).rejects.toBeInstanceOf(EngineProcessCrashedError);
    await engine.unload();
    await engine.load(params);
    await expect(engine.tokenize('Hi')).resolves.toEqual({tokens: [2]});
  });

  it('finishes releasing a superseded load before binding the next one', async () => {
    const {engine, worker, bind} = setup();
    let finish!: () => void;
    worker.load.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          finish = resolve;
        }),
    );
    const first = engine.load(params);
    await flush();
    const second = engine.load({...params, model: 'two.gguf'});
    expect(bind).toHaveBeenCalledTimes(1);
    finish();
    await expect(first).rejects.toBeInstanceOf(EngineLoadSupersededError);
    await second;
    expect(worker.unload.mock.invocationCallOrder[0]).toBeLessThan(
      bind.mock.invocationCallOrder[1],
    );
    expect(engine.isLoaded()).toBe(true);
  });

  it('retries a failed release before it can load another model', async () => {
    const {engine, worker, bind} = setup();
    await engine.load(params);
    worker.unload.mockRejectedValueOnce(new Error('busy'));
    await expect(engine.load(params)).rejects.toThrow('busy');
    expect(bind).toHaveBeenCalledTimes(1);
    expect(engine.isLoaded()).toBe(false);
    await engine.load(params);
    expect(worker.unload).toHaveBeenCalledTimes(2);
    expect(engine.isLoaded()).toBe(true);
  });

  it('rejects outstanding tokenization when the worker is released even if it delivers a late reply', async () => {
    const {engine, worker} = setup();
    await engine.load(params);
    let finish!: () => void;
    worker.tokenize.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = () => resolve({tokens: [4]});
        }),
    );
    const result = engine.tokenize('test');
    const outcome = result.then(
      () => 'unexpected stale result',
      error => error,
    );
    await engine.unload();
    finish();
    expect(await outcome).toBeInstanceOf(EngineNotLoadedError);
  });

  it('recovers if the process disappears during release', async () => {
    const {engine, worker, deaths} = setup();
    await engine.load(params);
    worker.unload.mockImplementationOnce(pending);
    const release = engine.unload();
    await flush();
    deaths[0]();
    await release;
    await engine.load(params);
    expect(engine.isLoaded()).toBe(true);
  });

  it('does not quarantine an ordinary load error or a detached session', async () => {
    const {engine, worker, deaths, crash} = setup();
    worker.load.mockRejectedValueOnce(new Error('missing file'));
    await expect(engine.load(params)).rejects.toThrow('missing file');
    expect(worker.unload).toHaveBeenCalledTimes(1);
    deaths[0]();
    expect(crash).not.toHaveBeenCalled();
    await engine.load(params);
    await engine.unload();
    deaths[1]();
    expect(crash).not.toHaveBeenCalled();
  });
});
