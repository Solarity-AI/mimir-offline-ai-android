import {backendForDevices, buildLadder, rungsBelow} from '../ladder';
import {BACKEND_ORDER, BackendId, CapabilityReport, DenyReason} from '../types';
import type {LadderInput} from '../ladder';

const fullReport: CapabilityReport = {
  hexagonDevice: 'HTP0',
  openclDevice: 'GPUOpenCL',
  gpu: {isSupported: true},
};

const input = (over: Partial<LadderInput> = {}): LadderInput => ({
  preferred: 'hexagon',
  request: {
    nGpuLayers: 37,
    flashAttnType: 'off',
    modelFilename: 'model-Q4_0.gguf',
  },
  report: fullReport,
  quarantined: new Set<BackendId>(),
  ...over,
});

const backends = (plan: ReturnType<typeof buildLadder>) =>
  plan.rungs.map(r => r.backend);

const reasonFor = (plan: ReturnType<typeof buildLadder>, b: BackendId) =>
  plan.denied.find(d => d.backend === b)?.reason;

describe('backendForDevices', () => {
  it.each([
    [undefined, 'cpu'],
    [[], 'cpu'],
    [['CPU'], 'cpu'],
    [['HTP0'], 'hexagon'],
    [['HTP*'], 'hexagon'],
    [['CPU', 'HTP2'], 'hexagon'],
    [['GPUOpenCL'], 'opencl'],
    [['Adreno'], 'opencl'],
  ])('%j runs on %s', (devices, expected) => {
    expect(backendForDevices(devices as string[] | undefined)).toBe(expected);
  });
});

describe('buildLadder order', () => {
  it('goes hexagon, opencl, cpu when everything is available', () => {
    const plan = buildLadder(input());
    expect(backends(plan)).toEqual(['hexagon', 'opencl', 'cpu']);
    expect(plan.denied).toEqual([]);
  });

  it('keeps the user selection untouched as the first rung', () => {
    const plan = buildLadder(input());
    expect(plan.rungs[0]).toEqual({backend: 'hexagon', overrides: {}});
  });

  it('gives fallback rungs their own devices and layers', () => {
    const plan = buildLadder(input());
    expect(plan.rungs[1].overrides).toEqual({
      devices: ['GPUOpenCL'],
      n_gpu_layers: 37,
    });
    expect(plan.rungs[2].overrides).toEqual({
      devices: ['CPU'],
      n_gpu_layers: 0,
    });
  });

  it('offloads every layer on an OpenCL fallback when the selection set none', () => {
    const plan = buildLadder(
      input({request: {...input().request, nGpuLayers: 0}}),
    );
    expect(plan.rungs[1].overrides.n_gpu_layers).toBe(99);
  });

  it('starts at the preference and never climbs above it', () => {
    const plan = buildLadder(input({preferred: 'opencl'}));
    expect(backends(plan)).toEqual(['opencl', 'cpu']);
    expect(reasonFor(plan, 'hexagon')).toBe('above-preference');
  });

  it('is only cpu for a cpu preference, with no overrides', () => {
    const plan = buildLadder(input({preferred: 'cpu'}));
    expect(plan.rungs).toEqual([{backend: 'cpu', overrides: {}}]);
    expect(reasonFor(plan, 'hexagon')).toBe('above-preference');
    expect(reasonFor(plan, 'opencl')).toBe('above-preference');
  });

  it.each(BACKEND_ORDER.map(b => [b]))(
    'always ends with exactly one cpu rung (preferred %s, nothing usable)',
    preferred => {
      const plan = buildLadder(
        input({
          preferred,
          report: {gpu: {isSupported: false, reason: 'no_adreno'}},
          quarantined: new Set<BackendId>(['hexagon', 'opencl', 'cpu']),
        }),
      );
      expect(plan.rungs[plan.rungs.length - 1].backend).toBe('cpu');
      expect(backends(plan).filter(b => b === 'cpu')).toHaveLength(1);
    },
  );

  it('keeps a strict hexagon > opencl > cpu order in every plan', () => {
    for (const preferred of BACKEND_ORDER) {
      const order = backends(buildLadder(input({preferred}))).map(b =>
        BACKEND_ORDER.indexOf(b),
      );
      expect([...order].sort()).toEqual(order);
    }
  });
});

describe('buildLadder deny reasons', () => {
  const cases: Array<[DenyReason, Partial<LadderInput>, BackendId]> = [
    ['quarantined', {quarantined: new Set<BackendId>(['opencl'])}, 'opencl'],
    ['above-preference', {preferred: 'opencl'}, 'hexagon'],
    ['no-device', {report: {...fullReport, openclDevice: undefined}}, 'opencl'],
    [
      'emulator',
      {report: {...fullReport, gpu: {isSupported: false, reason: 'simulator'}}},
      'opencl',
    ],
    [
      'no-adreno',
      {report: {...fullReport, gpu: {isSupported: false, reason: 'no_adreno'}}},
      'opencl',
    ],
    [
      'missing-cpu-features',
      {
        report: {
          ...fullReport,
          gpu: {isSupported: false, reason: 'missing_cpu_features'},
        },
      },
      'opencl',
    ],
    [
      'gpu-unknown',
      {report: {...fullReport, gpu: {isSupported: false}}},
      'opencl',
    ],
    [
      'quant-unsupported',
      {request: {...input().request, modelFilename: 'model-Q4_K_M.gguf'}},
      'opencl',
    ],
    [
      'flash-attn-unsupported',
      {request: {...input().request, flashAttnType: 'on'}},
      'opencl',
    ],
  ];

  it('covers every DenyReason', () => {
    const all: DenyReason[] = [
      'quarantined',
      'above-preference',
      'no-device',
      'emulator',
      'no-adreno',
      'missing-cpu-features',
      'gpu-unknown',
      'quant-unsupported',
      'flash-attn-unsupported',
    ];
    expect(cases.map(c => c[0]).sort()).toEqual([...all].sort());
  });

  it.each(cases)('%s drops the backend', (reason, over, backend) => {
    const plan = buildLadder(input(over));
    expect(reasonFor(plan, backend)).toBe(reason);
    expect(backends(plan)).not.toContain(backend);
    expect(backends(plan)).toContain('cpu');
  });

  it.each([
    ['unknown', 'gpu-unknown'],
    ['ios_version', 'gpu-unknown'],
  ] as const)('maps GPU check reason %s to %s', (gpuReason, expected) => {
    const plan = buildLadder(
      input({
        report: {...fullReport, gpu: {isSupported: false, reason: gpuReason}},
      }),
    );
    expect(reasonFor(plan, 'opencl')).toBe(expected);
  });

  it('drops a quarantined preference but keeps the rungs below it', () => {
    const plan = buildLadder(
      input({quarantined: new Set<BackendId>(['hexagon'])}),
    );
    expect(reasonFor(plan, 'hexagon')).toBe('quarantined');
    expect(backends(plan)).toEqual(['opencl', 'cpu']);
  });

  it('never applies fallback heuristics to the user selection', () => {
    const plan = buildLadder(
      input({
        preferred: 'opencl',
        request: {
          nGpuLayers: 99,
          flashAttnType: 'on',
          modelFilename: 'model-Q8_0.gguf',
        },
        report: {gpu: {isSupported: false, reason: 'no_adreno'}},
      }),
    );
    expect(plan.rungs[0]).toEqual({backend: 'opencl', overrides: {}});
  });

  it('allows OpenCL when the weight type cannot be read from the name', () => {
    const plan = buildLadder(
      input({request: {...input().request, modelFilename: 'custom.gguf'}}),
    );
    expect(backends(plan)).toContain('opencl');
  });

  it('never denies cpu, even when quarantined', () => {
    const plan = buildLadder(input({quarantined: new Set<BackendId>(['cpu'])}));
    expect(backends(plan)).toContain('cpu');
    expect(reasonFor(plan, 'cpu')).toBeUndefined();
  });
});

describe('rungsBelow', () => {
  it('returns only the rungs under a backend', () => {
    const plan = buildLadder(input());
    expect(rungsBelow(plan, 'hexagon').map(r => r.backend)).toEqual([
      'opencl',
      'cpu',
    ]);
    expect(rungsBelow(plan, 'opencl').map(r => r.backend)).toEqual(['cpu']);
    expect(rungsBelow(plan, 'cpu')).toEqual([]);
  });
});
