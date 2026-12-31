import {ggufFileSize, ggufMetadata} from '../../../../jest/fixtures/ggufMemory';
import {parseGGUFMetadata} from '../../../utils/memoryEstimator';
import type {NativeBackendDeviceInfo} from 'llama.rn';

import {
  BrokerDeps,
  initWithFallback,
  isBackendInitError,
  modelQuarantineKey,
  probeCapabilities,
} from '../broker';
import {KeyValueStorage, Quarantine} from '../quarantine';
import {
  EXIT_REASON,
  ExitRecord,
  LoadSentinel,
  parseSentinel,
  SentinelFile,
} from '../sentinel';
import {BackendParams} from '../types';

class MemoryStorage implements KeyValueStorage {
  data = new Map<string, string>();
  getItem = async (key: string) => this.data.get(key) ?? null;
  setItem = async (key: string, value: string) => {
    this.data.set(key, value);
  };
  removeItem = async (key: string) => {
    this.data.delete(key);
  };
}

// The exact message llama.rn's native init throws (RNLlamaJSI.cpp).
const LOAD_ERROR = 'Failed to load model';

const device = (deviceName: string, type: string): NativeBackendDeviceInfo =>
  ({deviceName, type, backend: type}) as unknown as NativeBackendDeviceInfo;

const MODEL = {filename: 'model-Q4_0.gguf', key: 'sha-of-model'};

type Params = BackendParams & {n_ctx: number};

describe('initWithFallback', () => {
  let storage: MemoryStorage;
  let deps: BrokerDeps;
  let warn: jest.SpyInstance;
  let log: jest.SpyInstance;

  const newDeps = (over: Partial<BrokerDeps> = {}): BrokerDeps => ({
    platform: () => 'android',
    discoverDevices: jest
      .fn()
      .mockResolvedValue([device('HTP0', 'accel'), device('GPUOpenCL', 'gpu')]),
    checkGpu: jest.fn().mockResolvedValue({isSupported: true}),
    fingerprint: jest.fn().mockResolvedValue('build-1'),
    quarantine: new Quarantine({storage, now: () => 5000}),
    now: () => 5000,
    ...over,
  });

  const hexagon: Params = {
    devices: ['HTP0'],
    n_gpu_layers: 37,
    flash_attn_type: 'off',
    n_ctx: 4096,
  };

  const run = (
    init: jest.Mock,
    params: Params = hexagon,
    d: BrokerDeps = deps,
  ) => initWithFallback({params, model: MODEL, init, deps: d});

  beforeEach(() => {
    storage = new MemoryStorage();
    deps = newDeps();
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    log = jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
    log.mockRestore();
  });

  it('takes the CPU path for short prompts without starting a GPU probe', async () => {
    const init = jest.fn().mockResolvedValue('cpu');
    const result = await initWithFallback({
      params: hexagon,
      model: MODEL,
      init,
      deps,
      routing: {
        promptTokens: 511,
        crossoverPromptTokens: 512,
        residentBytes: 0,
      },
    });
    expect(result.params).toEqual({
      ...hexagon,
      devices: ['CPU'],
      n_gpu_layers: 0,
    });
    expect(deps.discoverDevices).not.toHaveBeenCalled();
    expect(deps.checkGpu).not.toHaveBeenCalled();
  });

  it('tries a calibrated long prompt on OpenCL and quarantines only its failed init', async () => {
    const file = 'gemma-3-4b-it-Q4_0';
    const init = jest
      .fn()
      .mockRejectedValueOnce(new Error(LOAD_ERROR))
      .mockResolvedValue('cpu');
    const params = {devices: ['CPU'], n_gpu_layers: 0, n_ctx: 4096};
    const result = await initWithFallback({
      params,
      model: MODEL,
      init,
      deps,
      routing: {
        promptTokens: 1200,
        crossoverPromptTokens: 512,
        residentBytes: 0,
        memory: {
          metadata: parseGGUFMetadata(ggufMetadata(file)),
          weightsBytes: ggufFileSize(file),
          availableBytes: 8e9,
          budgetBytes: 12e9,
          nCtx: params.n_ctx,
          kvType: 'f16',
          repack: false,
          useMmap: true,
        },
      },
    });
    expect(init.mock.calls).toEqual([
      [{...params, devices: ['GPUOpenCL'], n_gpu_layers: 99}],
      [params],
    ]);
    expect(result.backend).toBe('cpu');
    expect(await deps.quarantine.backendsFor('build-1', MODEL.key)).toEqual(
      new Set(['opencl']),
    );
  });

  it('loads the selection once, untouched, with no probe when nothing fails', async () => {
    const init = jest.fn().mockResolvedValue('ctx');
    const result = await run(init);
    expect(result).toEqual({ctx: 'ctx', params: hexagon, backend: 'hexagon'});
    expect(init).toHaveBeenCalledTimes(1);
    expect(init.mock.calls[0][0]).toEqual(hexagon);
    expect(deps.discoverDevices).not.toHaveBeenCalled();
    expect(deps.checkGpu).not.toHaveBeenCalled();
    expect(await deps.quarantine.list()).toEqual([]);
  });

  it.each([
    ['ios', ['Metal']],
    ['ios', ['HTP0']],
    ['android', ['CPU']],
  ])(
    'passes through on %s with %j (nothing to fall back to)',
    async (platform, devices) => {
      deps = newDeps({platform: () => platform});
      const init = jest.fn().mockRejectedValue(new Error(LOAD_ERROR));
      await expect(run(init, {...hexagon, devices})).rejects.toThrow(
        LOAD_ERROR,
      );
      expect(init).toHaveBeenCalledTimes(1);
      expect(deps.fingerprint).not.toHaveBeenCalled();
      expect(await deps.quarantine.list()).toEqual([]);
    },
  );

  it('falls back from Hexagon to OpenCL on a typed init error and quarantines Hexagon', async () => {
    const init = jest
      .fn()
      .mockRejectedValueOnce(new Error(LOAD_ERROR))
      .mockResolvedValueOnce('ctx');
    const result = await run(init);
    expect(result.backend).toBe('opencl');
    expect(init.mock.calls[1][0]).toEqual({
      ...hexagon,
      devices: ['GPUOpenCL'],
      n_gpu_layers: 37,
    });
    expect(await deps.quarantine.list()).toEqual([
      {
        fingerprint: 'build-1',
        modelSha256: 'sha-of-model',
        backend: 'hexagon',
        nGpuLayers: 37,
        reason: 'init-error',
        at: 5000,
      },
    ]);
  });

  it('falls back to CPU when OpenCL is denied, keeping other settings', async () => {
    deps = newDeps({
      checkGpu: jest
        .fn()
        .mockResolvedValue({isSupported: false, reason: 'no_adreno'}),
    });
    const init = jest
      .fn()
      .mockRejectedValueOnce(new Error(LOAD_ERROR))
      .mockResolvedValueOnce('ctx');
    const result = await run(init);
    expect(result).toEqual({
      ctx: 'ctx',
      backend: 'cpu',
      params: {...hexagon, devices: ['CPU'], n_gpu_layers: 0},
    });
    expect(init).toHaveBeenCalledTimes(2);
  });

  it('walks every rung once down to CPU and quarantines each failed one', async () => {
    const init = jest
      .fn()
      .mockRejectedValueOnce(new Error(LOAD_ERROR))
      .mockRejectedValueOnce(new Error(`${LOAD_ERROR} (opencl)`))
      .mockResolvedValueOnce('ctx');
    const result = await run(init);
    expect(result.backend).toBe('cpu');
    expect(init.mock.calls.map(c => c[0].devices)).toEqual([
      ['HTP0'],
      ['GPUOpenCL'],
      ['CPU'],
    ]);
    expect(
      (await deps.quarantine.list()).map(e => [e.backend, e.nGpuLayers]),
    ).toEqual([
      ['hexagon', 37],
      ['opencl', 37],
    ]);
  });

  it('skips a quarantined backend on the next load without trying it', async () => {
    const failing = jest
      .fn()
      .mockRejectedValueOnce(new Error(LOAD_ERROR))
      .mockResolvedValueOnce('ctx');
    await run(failing);

    // Next app start: a fresh quarantine instance over the same storage.
    deps = newDeps();
    const init = jest.fn().mockResolvedValue('ctx2');
    const result = await run(init);
    expect(init).toHaveBeenCalledTimes(1);
    expect(init.mock.calls[0][0].devices).toEqual(['GPUOpenCL']);
    expect(result.backend).toBe('opencl');
  });

  it('tries a quarantined backend again for another model or device build', async () => {
    await run(
      jest
        .fn()
        .mockRejectedValueOnce(new Error(LOAD_ERROR))
        .mockResolvedValueOnce('ctx'),
    );
    const otherModel = jest.fn().mockResolvedValue('ctx');
    await initWithFallback({
      params: hexagon,
      model: {...MODEL, key: 'other-sha'},
      init: otherModel,
      deps,
    });
    expect(otherModel.mock.calls[0][0].devices).toEqual(['HTP0']);

    const updated = jest.fn().mockResolvedValue('ctx');
    await run(
      updated,
      hexagon,
      newDeps({fingerprint: jest.fn().mockResolvedValue('build-2')}),
    );
    expect(updated.mock.calls[0][0].devices).toEqual(['HTP0']);
  });

  it('rethrows an untyped error without retrying or quarantining', async () => {
    const init = jest.fn().mockRejectedValue(new Error('Native init failed'));
    await expect(run(init)).rejects.toThrow('Native init failed');
    expect(init).toHaveBeenCalledTimes(1);
    expect(await deps.quarantine.list()).toEqual([]);
  });

  it('quarantines nothing when CPU fails too (a broken file, not a backend)', async () => {
    const init = jest.fn().mockRejectedValue(new Error(LOAD_ERROR));
    await expect(run(init)).rejects.toThrow(LOAD_ERROR);
    expect(init.mock.calls.map(c => c[0].devices)).toEqual([
      ['HTP0'],
      ['GPUOpenCL'],
      ['CPU'],
    ]);
    expect(await deps.quarantine.list()).toEqual([]);
  });

  it('stops on an untyped error during a fallback attempt', async () => {
    const init = jest
      .fn()
      .mockRejectedValueOnce(new Error(LOAD_ERROR))
      .mockRejectedValueOnce(new Error('Context limit reached'));
    await expect(run(init)).rejects.toThrow('Context limit reached');
    expect(init).toHaveBeenCalledTimes(2);
    expect(await deps.quarantine.list()).toEqual([]);
  });

  it('falls back from an OpenCL selection straight to CPU', async () => {
    const init = jest
      .fn()
      .mockRejectedValueOnce(new Error(LOAD_ERROR))
      .mockResolvedValueOnce('ctx');
    const result = await run(init, {...hexagon, devices: ['GPUOpenCL']});
    expect(result.backend).toBe('cpu');
    expect(init.mock.calls[1][0].devices).toEqual(['CPU']);
  });

  it('still falls back when the fingerprint read fails', async () => {
    deps = newDeps({
      fingerprint: jest.fn().mockRejectedValue(new Error('no native')),
    });
    const init = jest
      .fn()
      .mockRejectedValueOnce(new Error(LOAD_ERROR))
      .mockResolvedValueOnce('ctx');
    await run(init);
    expect((await deps.quarantine.list())[0].fingerprint).toBe('unknown');
  });

  it('still reaches CPU when device discovery and the GPU check fail', async () => {
    deps = newDeps({
      discoverDevices: jest.fn().mockRejectedValue(new Error('x')),
      checkGpu: jest.fn().mockRejectedValue(new Error('y')),
    });
    const init = jest
      .fn()
      .mockRejectedValueOnce(new Error(LOAD_ERROR))
      .mockResolvedValueOnce('ctx');
    const result = await run(init);
    expect(result.backend).toBe('cpu');
  });
});

describe('isBackendInitError', () => {
  it.each([
    [new Error('Failed to load model'), true],
    ['Failed to load model', true],
    [new Error('[RNLlama] failed to load model: x'), true],
    [new Error('Native init failed'), false],
    [new Error('Context limit reached'), false],
    [undefined, false],
  ])('%p -> %p', (error, expected) => {
    expect(isBackendInitError(error)).toBe(expected);
  });
});

describe('modelQuarantineKey', () => {
  it('uses the SHA-256 when known', () => {
    expect(modelQuarantineKey({id: 'a/b/c.gguf', size: 10, hash: 'abc'})).toBe(
      'abc',
    );
  });

  it('falls back to a stable id and size key before hashing', () => {
    expect(modelQuarantineKey({id: 'a/b/c.gguf', size: 10})).toBe(
      'id:a/b/c.gguf:10',
    );
    expect(modelQuarantineKey({id: 'x'})).toBe('id:x:0');
  });
});

describe('probeCapabilities', () => {
  it('picks a concrete Hexagon session and the GPU device', async () => {
    const report = await probeCapabilities({
      discoverDevices: jest
        .fn()
        .mockResolvedValue([
          device('HTP*', 'accel'),
          device('HTP1', 'accel'),
          device('GPUOpenCL', 'gpu'),
        ]),
      checkGpu: jest
        .fn()
        .mockResolvedValue({isSupported: false, reason: 'simulator'}),
    });
    expect(report).toEqual({
      hexagonDevice: 'HTP1',
      openclDevice: 'GPUOpenCL',
      gpu: {isSupported: false, reason: 'simulator'},
    });
  });
});

describe('initWithFallback with the load sentinel', () => {
  /** One file on a fake disk that outlives a process. */
  class MemoryFile implements SentinelFile {
    text: string | null = null;
    read = async () => this.text;
    write = async (text: string) => {
      this.text = text;
    };
    remove = async () => {
      this.text = null;
    };
  }

  let storage: MemoryStorage;
  let file: MemoryFile;
  let history: ExitRecord[] | null;
  let warn: jest.SpyInstance;
  let log: jest.SpyInstance;

  /** Deps of one app process: same storage and disk, fresh caches. */
  const launch = (over: Partial<BrokerDeps> = {}) => {
    const quarantine = new Quarantine({storage, now: () => 5000});
    const sentinel = new LoadSentinel({
      platform: () => 'android',
      file,
      exitHistory: async () => history,
      quarantine,
      appVersion: () => '1.0.0',
      now: () => 5000,
    });
    const deps: BrokerDeps = {
      platform: () => 'android',
      discoverDevices: jest
        .fn()
        .mockResolvedValue([
          device('HTP0', 'accel'),
          device('GPUOpenCL', 'gpu'),
        ]),
      checkGpu: jest.fn().mockResolvedValue({isSupported: true}),
      fingerprint: jest.fn().mockResolvedValue('build-1'),
      quarantine,
      now: () => 5000,
      sentinel,
      ...over,
    };
    return {deps, sentinel};
  };

  const hexagon: Params = {
    devices: ['HTP0'],
    n_gpu_layers: 37,
    flash_attn_type: 'off',
    n_ctx: 4096,
  };

  const run = (init: jest.Mock, deps: BrokerDeps, params: Params = hexagon) =>
    initWithFallback({params, model: MODEL, init, deps});

  /** An init that kills the process: what is on disk at that moment stays. */
  const crashOn = (disk: {text?: string | null}) =>
    jest.fn(() => {
      disk.text = file.text;
      return new Promise<never>(() => {});
    });

  beforeEach(() => {
    storage = new MemoryStorage();
    file = new MemoryFile();
    history = null;
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    log = jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
    log.mockRestore();
  });

  it('arms each attempt with that rung and keeps it until the first token', async () => {
    const {deps, sentinel} = launch();
    const seen: Array<string | null> = [];
    const init = jest.fn(async () => {
      seen.push(file.text);
      if (seen.length === 1) {
        throw new Error(LOAD_ERROR);
      }
      return 'ctx';
    });
    const result = await run(init, deps);
    expect(result.backend).toBe('opencl');
    expect(seen.map(text => parseSentinel(text!))).toEqual([
      expect.objectContaining({
        backend: 'hexagon',
        nGpuLayers: 37,
        ctx: 4096,
        modelSha256: 'sha-of-model',
        fingerprint: 'build-1',
        appVersion: '1.0.0',
        phase: 'loading',
      }),
      expect.objectContaining({backend: 'opencl', phase: 'loading'}),
    ]);
    // Loaded, waiting for the first token.
    expect(parseSentinel(file.text!)).toMatchObject({
      backend: 'opencl',
      phase: 'loaded',
    });
    await sentinel.disarm();
    expect(file.text).toBeNull();
  });

  it('clears the sentinel when every rung fails cleanly', async () => {
    const {deps} = launch();
    const init = jest.fn().mockRejectedValue(new Error(LOAD_ERROR));
    await expect(run(init, deps)).rejects.toThrow(LOAD_ERROR);
    expect(init).toHaveBeenCalledTimes(3);
    expect(file.text).toBeNull();
  });

  it('arms an Android CPU selection too, with nothing to fall back to', async () => {
    const {deps} = launch();
    const init = jest.fn().mockResolvedValue('ctx');
    await run(init, deps, {...hexagon, devices: ['CPU'], n_gpu_layers: 0});
    expect(parseSentinel(file.text!)).toMatchObject({
      backend: 'cpu',
      phase: 'loaded',
    });
    expect(deps.discoverDevices).not.toHaveBeenCalled();
  });

  it('skips the selection that crashed the last process, then says why', async () => {
    const disk: {text?: string | null} = {};
    run(crashOn(disk), launch().deps); // never settles: the process died
    await new Promise(setImmediate);
    expect(parseSentinel(disk.text!)?.backend).toBe('hexagon');

    file.text = disk.text!;
    history = [
      {reason: EXIT_REASON.CRASH_NATIVE, importance: 100, timestamp: 5001},
    ];
    const next = launch();
    const init = jest.fn().mockResolvedValue('ctx');
    const result = await run(init, next.deps);
    expect(result.backend).toBe('opencl');
    expect(init.mock.calls.map(c => c[0].devices)).toEqual([['GPUOpenCL']]);
    expect(await next.sentinel.recover()).toEqual({
      backend: 'hexagon',
      modelSha256: 'sha-of-model',
      cause: 'native-crash',
    });
  });

  // #8 left this open: a native crash on the OpenCL fallback recorded nothing.
  it('quarantines an OpenCL fallback that crashed the process', async () => {
    const disk: {text?: string | null} = {};
    const crashing = crashOn(disk);
    const init = jest.fn(async (params: Params) => {
      if (params.devices?.[0] === 'HTP0') {
        throw new Error(LOAD_ERROR);
      }
      return crashing();
    });
    run(init, launch().deps);
    await new Promise(setImmediate);
    expect(parseSentinel(disk.text!)).toMatchObject({
      backend: 'opencl',
      phase: 'loading',
    });

    // Next start: Hexagon fails cleanly again, OpenCL is skipped, CPU loads.
    file.text = disk.text!;
    const next = launch();
    const retry = jest
      .fn()
      .mockRejectedValueOnce(new Error(LOAD_ERROR))
      .mockResolvedValueOnce('ctx');
    const result = await run(retry, next.deps);
    expect(result.backend).toBe('cpu');
    expect(retry.mock.calls.map(c => c[0].devices)).toEqual([
      ['HTP0'],
      ['CPU'],
    ]);
    expect(
      (await next.deps.quarantine.list()).map(e => [e.backend, e.reason]),
    ).toEqual([
      ['opencl', 'native-crash'],
      ['hexagon', 'init-error'],
    ]);
  });
});
