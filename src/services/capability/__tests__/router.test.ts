import {ggufMetadata, ggufFileSize} from '../../../../jest/fixtures/ggufMemory';
import {parseGGUFMetadata} from '../../../utils/memoryEstimator';
import {buildLadder, LadderInput} from '../ladder';
import type {BackendId, CapabilityReport} from '../types';

const model = 'gemma-3-4b-it-Q4_0';
const memory = {
  metadata: parseGGUFMetadata(ggufMetadata(model)),
  weightsBytes: ggufFileSize(model),
  availableBytes: 8e9,
  budgetBytes: 12e9,
  nCtx: 4096,
  kvType: 'f16',
  repack: false,
  useMmap: true,
};
const report: CapabilityReport = {
  openclDevice: 'GPUOpenCL',
  gpu: {isSupported: true},
};
const input: LadderInput = {
  preferred: 'cpu',
  request: {modelFilename: model + '.gguf', nGpuLayers: 0},
  quarantined: new Set<BackendId>(),
  report,
};
const routing = {
  promptTokens: 512,
  crossoverPromptTokens: 512,
  residentBytes: 0,
  memory,
};
const cpu = {backend: 'cpu', overrides: {devices: ['CPU'], n_gpu_layers: 0}};
const gpu = {
  backend: 'opencl',
  overrides: {devices: ['GPUOpenCL'], n_gpu_layers: 99},
};

describe('automatic prompt routing', () => {
  it('selects OpenCL at the certified crossover and keeps an explicit CPU fallback', () => {
    expect(buildLadder({...input, routing}).rungs).toEqual([gpu, cpu]);
    expect(
      buildLadder({...input, routing: {...routing, promptTokens: 2048}}).rungs,
    ).toEqual([gpu, cpu]);
  });

  it.each([511, 0, -1, 512.5, NaN, Infinity])(
    'chooses CPU for a short or invalid count %s',
    promptTokens => {
      expect(
        buildLadder({
          ...input,
          preferred: 'opencl',
          routing: {...routing, promptTokens},
        }).rungs,
      ).toEqual([cpu]);
    },
  );

  it.each([undefined, NaN, Infinity, -1, 0, 12.5])(
    'leaves the original ladder untouched without a valid rule (%s)',
    crossoverPromptTokens => {
      const manual = {...input, preferred: 'hexagon' as const};
      expect(
        buildLadder({...manual, routing: {...routing, crossoverPromptTokens}}),
      ).toEqual(buildLadder(manual));
    },
  );

  it('honors quarantine and negative probes even when the original preference was GPU', () => {
    const request = {...input, preferred: 'opencl' as const, routing};
    const quarantined = new Set<BackendId>(['opencl', 'cpu']);
    expect(buildLadder({...request, quarantined}).rungs).toEqual([cpu]);
    for (const reason of [
      'probe-crashed',
      'probe-timeout',
      'denylisted',
      'build-failed',
    ] as const) {
      const probe = {opencl: {available: false, reason, facts: {}}};
      expect(
        buildLadder({...request, report: {...report, probe}}).rungs,
      ).toEqual([cpu]);
    }
  });

  it('keeps all automatic choices subject to GPU compatibility checks', () => {
    const request = {...input, preferred: 'opencl' as const, routing};
    for (const patch of [
      {report: {...report, openclDevice: undefined}},
      {report: {...report, gpu: {isSupported: false}}},
      {request: {...input.request, flashAttnType: 'on' as const}},
      {request: {...input.request, modelFilename: 'model-Q4_K_M.gguf'}},
    ]) {
      expect(buildLadder({...request, ...patch}).rungs).toEqual([cpu]);
    }
  });

  it('requires a live memory admission including the still-resident context', () => {
    for (const patch of [
      {residentBytes: 11e9},
      {residentBytes: -1},
      {residentBytes: Infinity},
      {memory: undefined},
      {memory: {...memory, lowMemory: true}},
      {memory: {...memory, availableBytes: undefined}},
      {memory: {...memory, availableBytes: 100}},
      {memory: {...memory, metadata: undefined}},
    ]) {
      expect(
        buildLadder({
          ...input,
          preferred: 'opencl',
          routing: {...routing, ...patch},
        }).rungs,
      ).toEqual([cpu]);
    }
  });
});
