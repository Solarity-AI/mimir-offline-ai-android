import type {NativeBackendDeviceInfo} from 'llama.rn';

import {BrokerDeps, initWithFallback, probeCapabilities} from '../broker';
import {buildLadder} from '../ladder';
import type {LadderInput} from '../ladder';
import {
  CapabilityProbe,
  PROBE_STORAGE_KEY,
  PROBE_TTL_MS,
  ProbeDeps,
  parseProbeLines,
  verdictFromLines,
} from '../probe';
import {KeyValueStorage, Quarantine} from '../quarantine';
import {BackendId, BackendParams, ProbeTarget, ProbeVerdict} from '../types';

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

const lines = (values: Record<string, string | number>) =>
  Object.entries(values)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');

// What the native probe answers on a working Snapdragon 8 Elite.
const OPENCL_OK = {
  status: 'ok',
  target: 'opencl',
  'gl.renderer': 'Adreno (TM) 830',
  'opencl.loaded': 1,
  'opencl.device.name': 'QUALCOMM Adreno(TM) 830',
  'opencl.device.version': 'OpenCL 3.0 Adreno(TM) 830',
  'opencl.device.driver': 'OpenCL 3.0 QUALCOMM build: 0808.0.7',
  'opencl.context': 0,
  'opencl.build.plain': 0,
  'opencl.build.largeBuffer': 0,
};

const HEXAGON_OK = {
  status: 'ok',
  target: 'hexagon',
  'htp.rpcLoaded': 1,
  'htp.cdspErr': 0,
  'htp.cdsp': 1,
  'htp.arch': 79,
  'htp.archSource': 'dsp',
  'htp.skeleton': 'libggml-htp-v79.so',
  'htp.skeletonOk': 1,
};

const CRASHED = 'status=probe-crashed\ntarget=opencl\ndetail=disconnected';

describe('parseProbeLines', () => {
  it('splits on the first = and skips lines without a key', () => {
    expect(parseProbeLines('a=1\njunk\n=x\nb=c=d\n\n')).toEqual({
      a: '1',
      b: 'c=d',
    });
    expect(parseProbeLines(undefined)).toEqual({});
  });
});

describe('verdictFromLines', () => {
  const opencl = (over: Record<string, string | number> = {}) =>
    verdictFromLines('opencl', parseProbeLines(lines({...OPENCL_OK, ...over})));
  const hexagon = (over: Record<string, string | number> = {}) =>
    verdictFromLines(
      'hexagon',
      parseProbeLines(lines({...HEXAGON_OK, ...over})),
    );

  it('a fake probe crash yields available:false, reason:"probe-crashed"', () => {
    expect(verdictFromLines('opencl', parseProbeLines(CRASHED))).toEqual(
      expect.objectContaining({available: false, reason: 'probe-crashed'}),
    );
  });

  it('a hung probe yields probe-timeout', () => {
    expect(
      verdictFromLines('hexagon', {status: 'probe-timeout'}),
    ).toMatchObject({available: false, reason: 'probe-timeout'});
  });

  it.each([['probe-unavailable'], ['nonsense'], [undefined]])(
    'gives no verdict when the probe could not run (status %s)',
    status => {
      const parsed: Record<string, string> = status ? {status} : {};
      expect(verdictFromLines('opencl', parsed)).toBeUndefined();
    },
  );

  it('passes a working OpenCL driver and keeps its facts', () => {
    const verdict = opencl();
    expect(verdict).toMatchObject({available: true});
    expect(verdict?.reason).toBeUndefined();
    expect(verdict?.facts['opencl.device.driver']).toContain('0808');
  });

  it.each<[Record<string, string | number>, string]>([
    [{'opencl.loaded': 0}, 'no-library'],
    [{'opencl.device.name': ''}, 'no-device'],
    [{'opencl.context': -6}, 'no-device'],
    [{'opencl.build.plain': -11}, 'build-failed'],
    // llama.rn's OpenCL calls exit() on a GPU family it does not know.
    [
      {
        'opencl.device.name': 'Mali-G720',
        'opencl.device.version': 'OpenCL 3.0',
      },
      'denylisted',
    ],
  ])('OpenCL %j is unavailable: %s', (over, reason) => {
    expect(opencl(over)).toMatchObject({available: false, reason});
  });

  it('only notes a rejected large-buffer build', () => {
    expect(opencl({'opencl.build.largeBuffer': -43})).toMatchObject({
      available: true,
    });
  });

  it('denies a renderer on the denylist, with an optional driver match', () => {
    const parsed = parseProbeLines(lines(OPENCL_OK));
    expect(
      verdictFromLines('opencl', parsed, [{device: /Adreno \(TM\) 830/}]),
    ).toMatchObject({available: false, reason: 'denylisted'});
    expect(
      verdictFromLines('opencl', parsed, [
        {device: /Adreno/, driver: /0808\.0\.7/},
      ]),
    ).toMatchObject({reason: 'denylisted'});
    expect(
      verdictFromLines('opencl', parsed, [{device: /Adreno/, driver: /0999/}]),
    ).toMatchObject({available: true});
  });

  it('passes a Hexagon DSP whose skeleton matches', () => {
    expect(hexagon()).toMatchObject({available: true});
  });

  it.each<[Record<string, string | number>, string]>([
    [{'htp.rpcLoaded': 0}, 'no-library'],
    [{'htp.cdsp': 0}, 'no-dsp'],
    [{'htp.arch': ''}, 'unknown-arch'],
    [{'htp.skeletonOk': 0}, 'no-skeleton'],
  ])('Hexagon %j is unavailable: %s', (over, reason) => {
    expect(hexagon(over)).toMatchObject({available: false, reason});
  });

  it('does not read a failed DSP query as "no DSP"', () => {
    expect(hexagon({'htp.cdspErr': -1, 'htp.cdsp': 0})).toMatchObject({
      available: true,
    });
  });
});

describe('CapabilityProbe', () => {
  let storage: MemoryStorage;
  let clock: number;
  let log: jest.SpyInstance;
  let warn: jest.SpyInstance;

  const probe = (run: ProbeDeps['run']) =>
    new CapabilityProbe({run, storage, now: () => clock});

  beforeEach(() => {
    storage = new MemoryStorage();
    clock = 1_000;
    log = jest.spyOn(console, 'log').mockImplementation(() => {});
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    log.mockRestore();
    warn.mockRestore();
  });

  it('a fake probe crash yields available:false, reason:"probe-crashed"', async () => {
    const run = jest.fn().mockResolvedValue(CRASHED);
    expect(await probe(run).verdict('opencl', 'build-1')).toMatchObject({
      available: false,
      reason: 'probe-crashed',
    });
    expect(run).toHaveBeenCalledWith('opencl', 15_000);
  });

  it('gives no verdict without a native probe', async () => {
    expect(await probe(null).verdict('opencl', 'build-1')).toBeUndefined();
  });

  it('gives no verdict when the native call rejects', async () => {
    const run = jest.fn().mockRejectedValue(new Error('no module'));
    expect(await probe(run).verdict('opencl', 'build-1')).toBeUndefined();
  });

  it('runs one probe for concurrent callers in a session', async () => {
    const run = jest.fn().mockResolvedValue(lines(OPENCL_OK));
    const p = probe(run);
    const [a, b] = await Promise.all([
      p.verdict('opencl', 'build-1'),
      p.verdict('opencl', 'build-1'),
    ]);
    expect(a).toEqual(b);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('remembers a crash across sessions so the driver is not touched again', async () => {
    const run = jest.fn().mockResolvedValue(CRASHED);
    await probe(run).verdict('opencl', 'build-1');

    const nextSession = jest.fn();
    expect(await probe(nextSession).verdict('opencl', 'build-1')).toMatchObject(
      {reason: 'probe-crashed'},
    );
    expect(nextSession).not.toHaveBeenCalled();
  });

  it('retries a timeout in the next session (a slow first compile)', async () => {
    await probe(jest.fn().mockResolvedValue('status=probe-timeout')).verdict(
      'opencl',
      'build-1',
    );
    const nextSession = jest.fn().mockResolvedValue(lines(OPENCL_OK));
    expect(await probe(nextSession).verdict('opencl', 'build-1')).toMatchObject(
      {available: true},
    );
    expect(nextSession).toHaveBeenCalledTimes(1);
  });

  it('probes again after a system or engine update, or after the TTL', async () => {
    const run = jest.fn().mockResolvedValue(lines(OPENCL_OK));
    await probe(run).verdict('opencl', 'build-1');

    await probe(run).verdict('opencl', 'build-2');
    expect(run).toHaveBeenCalledTimes(2);

    clock += PROBE_TTL_MS;
    await probe(run).verdict('opencl', 'build-2');
    expect(run).toHaveBeenCalledTimes(3);
    // Only the current build's answers are kept.
    const stored = JSON.parse(storage.data.get(PROBE_STORAGE_KEY)!);
    expect(stored.map((e: {fingerprint: string}) => e.fingerprint)).toEqual([
      'build-2',
    ]);
  });

  it('keeps one answer per backend', async () => {
    const run = jest.fn(async (target: ProbeTarget) =>
      target === 'opencl' ? CRASHED : lines(HEXAGON_OK),
    );
    const p = probe(run);
    expect(await p.verdict('opencl', 'build-1')).toMatchObject({
      available: false,
    });
    expect(await p.verdict('hexagon', 'build-1')).toMatchObject({
      available: true,
    });
  });

  it('starts clean from a broken cache', async () => {
    storage.data.set(PROBE_STORAGE_KEY, '{not json');
    const run = jest.fn().mockResolvedValue(lines(OPENCL_OK));
    expect(await probe(run).verdict('opencl', 'build-1')).toMatchObject({
      available: true,
    });
  });

  it.each([
    {saved: []},
    {saved: {status: 'ok', 'opencl.device.name': 5}},
    {saved: {status: 'probe-unavailable'}},
    {saved: {status: 'probe-timeout'}},
  ])(
    'rechecks the device for an unusable saved answer (%j)',
    async ({saved}) => {
      storage.data.set(
        PROBE_STORAGE_KEY,
        JSON.stringify([
          {fingerprint: 'build-1', target: 'opencl', lines: saved, at: clock},
        ]),
      );
      const run = jest.fn().mockResolvedValue(lines(OPENCL_OK));
      expect(await probe(run).verdict('opencl', 'build-1')).toMatchObject({
        available: true,
      });
      expect(run).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps a newer result when a probe started before clear finishes last', async () => {
    let finish!: (text: string) => void;
    const first = new Promise<string>(resolve => (finish = resolve));
    const run = jest.fn().mockReturnValueOnce(first).mockResolvedValue(CRASHED);
    const p = probe(run);
    const previous = p.verdict('opencl', 'build-1');
    await new Promise(resolve => setImmediate(resolve));
    expect(run).toHaveBeenCalledTimes(1);
    await p.clear();
    expect(await p.verdict('opencl', 'build-1')).toMatchObject({
      available: false,
    });
    finish(lines(OPENCL_OK));
    await previous;
    expect(await probe(run).verdict('opencl', 'build-1')).toMatchObject({
      available: false,
      reason: 'probe-crashed',
    });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('does not start a stale device check when cleared during a storage read', async () => {
    let finish!: (value: null) => void;
    const pending = new Promise<null>(resolve => (finish = resolve));
    jest.spyOn(storage, 'getItem').mockReturnValueOnce(pending);
    const run = jest.fn().mockResolvedValue(lines(OPENCL_OK));
    const p = probe(run);
    const previous = p.verdict('opencl', 'build-1');
    await p.clear();
    finish(null);
    expect(await previous).toBeUndefined();
    expect(run).not.toHaveBeenCalled();
    expect(storage.data.has(PROBE_STORAGE_KEY)).toBe(false);
    expect(await p.verdict('opencl', 'build-1')).toMatchObject({
      available: true,
    });
  });

  it('clear() forgets every answer', async () => {
    const run = jest.fn().mockResolvedValue(CRASHED);
    const p = probe(run);
    await p.verdict('opencl', 'build-1');
    await p.clear();
    await p.verdict('opencl', 'build-1');
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('keeps both verdicts and reads storage once when opencl and hexagon run concurrently', async () => {
    const getSpy = jest.fn(async (key: string) => {
      await new Promise(resolve => setImmediate(resolve));
      return storage.data.get(key) ?? null;
    });
    const slowStorage: KeyValueStorage = {
      getItem: getSpy,
      setItem: storage.setItem,
      removeItem: storage.removeItem,
    };
    const run = jest.fn(async (target: ProbeTarget) =>
      target === 'opencl' ? CRASHED : lines(HEXAGON_OK),
    );
    const p = new CapabilityProbe({
      run,
      storage: slowStorage,
      now: () => clock,
    });

    const [openclVerdict, hexagonVerdict] = await Promise.all([
      p.verdict('opencl', 'build-1'),
      p.verdict('hexagon', 'build-1'),
    ]);

    expect(openclVerdict).toMatchObject({available: false});
    expect(hexagonVerdict).toMatchObject({available: true});
    expect(getSpy).toHaveBeenCalledTimes(1);

    const persisted = JSON.parse(storage.data.get(PROBE_STORAGE_KEY)!);
    expect(persisted.map((e: {target: string}) => e.target).sort()).toEqual([
      'hexagon',
      'opencl',
    ]);
  });
});

describe('buildLadder with probe verdicts', () => {
  const crashed: ProbeVerdict = {
    available: false,
    reason: 'probe-crashed',
    facts: {},
  };
  const buildFailed: ProbeVerdict = {
    available: false,
    reason: 'build-failed',
    facts: {},
  };

  const input = (
    preferred: BackendId,
    probe: LadderInput['report']['probe'],
  ): LadderInput => ({
    preferred,
    request: {
      nGpuLayers: 37,
      flashAttnType: 'off',
      modelFilename: 'model-Q4_0.gguf',
    },
    report: {
      hexagonDevice: 'HTP0',
      openclDevice: 'GPUOpenCL',
      gpu: {isSupported: true},
      probe,
    },
    quarantined: new Set(),
  });

  it('skips the selection when the probe crashed on it', () => {
    const plan = buildLadder(input('opencl', {opencl: crashed}));
    expect(plan.rungs.map(r => r.backend)).toEqual(['cpu']);
    expect(plan.denied).toContainEqual({
      backend: 'opencl',
      reason: 'probe-crashed',
    });
  });

  it('keeps the selection on a clean negative but skips such a fallback', () => {
    expect(
      buildLadder(input('opencl', {opencl: buildFailed})).rungs[0].backend,
    ).toBe('opencl');

    const plan = buildLadder(input('hexagon', {opencl: buildFailed}));
    expect(plan.rungs.map(r => r.backend)).toEqual(['hexagon', 'cpu']);
    expect(plan.denied).toContainEqual({
      backend: 'opencl',
      reason: 'probe-failed',
    });
  });

  it('a hexagon crash still leaves a working OpenCL fallback', () => {
    const plan = buildLadder(
      input('hexagon', {
        hexagon: {...crashed, reason: 'probe-timeout'},
        opencl: {available: true, facts: {}},
      }),
    );
    expect(plan.rungs.map(r => r.backend)).toEqual(['opencl', 'cpu']);
  });
});

describe('initWithFallback with the probe', () => {
  const device = (deviceName: string, type: string) =>
    ({deviceName, type, backend: type}) as unknown as NativeBackendDeviceInfo;
  const MODEL = {filename: 'model-Q4_0.gguf', key: 'sha-of-model'};
  const opencl: BackendParams = {
    devices: ['GPUOpenCL'],
    n_gpu_layers: 99,
    flash_attn_type: 'off',
  };
  let warn: jest.SpyInstance;
  let log: jest.SpyInstance;

  const deps = (probe?: BrokerDeps['probe']): BrokerDeps => ({
    platform: () => 'android',
    discoverDevices: jest
      .fn()
      .mockResolvedValue([device('HTP0', 'accel'), device('GPUOpenCL', 'gpu')]),
    checkGpu: jest.fn().mockResolvedValue({isSupported: true}),
    fingerprint: jest.fn().mockResolvedValue('build-1'),
    quarantine: new Quarantine({storage: new MemoryStorage(), now: () => 1}),
    now: () => 1,
    probe,
  });

  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    log = jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
    log.mockRestore();
  });

  it('loads on CPU without ever trying OpenCL when the probe crashed on it', async () => {
    const native = jest.fn().mockResolvedValue(CRASHED);
    const capabilityProbe = new CapabilityProbe({
      run: native,
      storage: new MemoryStorage(),
      now: () => 1,
    });
    const init = jest.fn().mockResolvedValue('ctx');

    const result = await initWithFallback({
      params: opencl,
      model: MODEL,
      init,
      deps: deps((t, fp) => capabilityProbe.verdict(t, fp)),
    });

    expect(result.backend).toBe('cpu');
    expect(init).toHaveBeenCalledTimes(1);
    expect(init.mock.calls[0][0]).toMatchObject({
      devices: ['CPU'],
      n_gpu_layers: 0,
    });
    expect(native).toHaveBeenCalledTimes(1);
    expect(native).toHaveBeenCalledWith('opencl', expect.any(Number));
  });

  it('loads the selection untouched when the probe passes it', async () => {
    const init = jest.fn().mockResolvedValue('ctx');
    const d = deps(async () => ({available: true, facts: {}}));
    const result = await initWithFallback({
      params: opencl,
      model: MODEL,
      init,
      deps: d,
    });
    expect(result).toEqual({ctx: 'ctx', params: opencl, backend: 'opencl'});
    expect(d.discoverDevices).not.toHaveBeenCalled();
  });

  it('plans as before when the probe has no verdict or throws', async () => {
    for (const probe of [
      async () => undefined,
      async () => {
        throw new Error('boom');
      },
    ]) {
      const init = jest.fn().mockResolvedValue('ctx');
      const result = await initWithFallback({
        params: opencl,
        model: MODEL,
        init,
        deps: deps(probe),
      });
      expect(result.backend).toBe('opencl');
      expect(init).toHaveBeenCalledTimes(1);
    }
  });

  it('never probes for a CPU selection', async () => {
    const probe = jest.fn();
    await initWithFallback({
      params: {devices: ['CPU'], n_gpu_layers: 0},
      model: MODEL,
      init: jest.fn().mockResolvedValue('ctx'),
      deps: deps(probe),
    });
    expect(probe).not.toHaveBeenCalled();
  });

  it('probeCapabilities adds verdicts for the selection and below', async () => {
    const probe = jest.fn(async (target: ProbeTarget) =>
      target === 'hexagon'
        ? {available: false, reason: 'probe-timeout' as const, facts: {}}
        : undefined,
    );
    const report = await probeCapabilities(deps(probe), {
      backend: 'hexagon',
      fingerprint: 'build-1',
    });
    expect(probe.mock.calls.map(c => c[0])).toEqual(['hexagon', 'opencl']);
    expect(report.probe).toEqual({
      hexagon: {available: false, reason: 'probe-timeout', facts: {}},
    });
    expect((await probeCapabilities(deps(probe))).probe).toBeUndefined();
  });
});
