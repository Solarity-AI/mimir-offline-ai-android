import * as fs from 'fs';
import * as path from 'path';

import {
  buildBenchConfig,
  cellCount,
  modelsForGates,
  parseFixtures,
  renderShellPlan,
  resolveBackends,
  resolveGates,
  shellPlan,
} from '../gates';
import {runCli} from '../commands';

const FIXTURES_FILE = path.resolve(
  __dirname,
  '../../../e2e/fixtures/s25-models.json',
);
const raw = () => JSON.parse(fs.readFileSync(FIXTURES_FILE, 'utf8'));
const fx = parseFixtures(raw());

describe('e2e/fixtures/s25-models.json', () => {
  it('pins every model by size and SHA-256 and maps every gate role', () => {
    for (const m of fx.models) {
      expect(m.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(m.size).toBeGreaterThan(0);
    }
    expect(fx.roles.benchmark.length).toBeGreaterThan(0);
    // The cold-load gate is about a 7-8B Q4 model: at least 4 GB on disk.
    const cold = fx.models.find(m => m.key === fx.roles['cold-load'])!;
    expect(cold.quant).toMatch(/^q4/);
    expect(cold.size).toBeGreaterThan(4e9);
  });

  it.each([
    ['a short hash', (f: any) => (f.models[0].sha256 = 'abc')],
    [
      'an uppercase hash',
      (f: any) => (f.models[0].sha256 = f.models[0].sha256.toUpperCase()),
    ],
    ['a zero size', (f: any) => (f.models[0].size = 0)],
    [
      'a filename with shell characters',
      (f: any) => (f.models[0].filename = 'x;rm -rf.gguf'),
    ],
    ['a repeated key', (f: any) => (f.models[1].key = f.models[0].key)],
    ['a role naming an unknown model', (f: any) => (f.roles.corrupt = 'nope')],
    ['an unknown backend', (f: any) => (f.backends = ['npu'])],
  ])('rejects %s', (_name, mutate) => {
    const f = raw();
    mutate(f);
    expect(() => parseFixtures(f)).toThrow(/s25-models.json/);
  });
});

describe('resolveGates', () => {
  it('expands sets and adds the models gate in run order', () => {
    expect(resolveGates('all')).toEqual([
      'download',
      'models',
      'benchmark',
      'cycles',
      'cold-load',
      'corrupt',
      'lifecycle',
    ]);
    expect(resolveGates('bench')).toEqual(['models', 'benchmark']);
    expect(resolveGates('lifecycle,cycles')).toEqual([
      'models',
      'cycles',
      'lifecycle',
    ]);
    expect(resolveGates(' cycles , cycles ')).toEqual(['models', 'cycles']);
  });

  it('runs the download gate alone without provisioning', () => {
    expect(resolveGates('download')).toEqual(['download']);
  });

  it('rejects unknown and empty gate lists', () => {
    expect(() => resolveGates('cycles,warp')).toThrow(/unknown gate "warp"/);
    expect(() => resolveGates(' , ')).toThrow(/no gates/);
  });
});

describe('resolveBackends', () => {
  it('accepts known backends once each and rejects others', () => {
    expect(resolveBackends('gpu,cpu,gpu')).toEqual(['gpu', 'cpu']);
    expect(() => resolveBackends('cpu,npu')).toThrow(/unknown backend/);
    expect(() => resolveBackends('')).toThrow(/no backends/);
  });
});

describe('buildBenchConfig', () => {
  const all = resolveGates('all');

  it('runs 100 load/generate/unload cycles alternating CPU and GPU', () => {
    const cfg = buildBenchConfig('cycles', fx, all, ['cpu']);
    expect(cellCount(cfg)).toBe(100);
    expect(cfg.backends).toEqual(['cpu', 'gpu']);
    expect(new Set(cfg.models.map(m => m.id)).size).toBe(50);
  });

  it('benchmarks pp512/tg128 once per launch on the chosen backends', () => {
    const cfg = buildBenchConfig('benchmark', fx, all, ['cpu', 'gpu']);
    expect(cfg.bench).toEqual({pp: 512, tg: 128, pl: 1, nr: 1});
    expect(cfg.backends).toEqual(['cpu', 'gpu']);
    expect(cellCount(cfg)).toBe(fx.roles.benchmark.length * 2);
  });

  it('provisions each model the selected gates load, once', () => {
    expect(modelsForGates(fx, resolveGates('models'))).toEqual(fx.models);
    const keys = modelsForGates(fx, resolveGates('cycles,lifecycle')).map(
      m => m.key,
    );
    expect(keys).toEqual([fx.roles.cycles]);
    const cfg = buildBenchConfig('models', fx, all, ['cpu']);
    const files = cfg.models.flatMap(m => m.quants.map(q => q.filename));
    expect(new Set(files).size).toBe(files.length);
    expect(files).toHaveLength(modelsForGates(fx, all).length);
  });

  it('gives the single-model gates one CPU cell with the pinned size', () => {
    for (const gate of ['download', 'cold-load', 'corrupt'] as const) {
      const cfg = buildBenchConfig(gate, fx, all, ['gpu']);
      const m = fx.models.find(x => x.key === fx.roles[gate])!;
      expect(cellCount(cfg)).toBe(1);
      expect(cfg.models[0].quants[0]).toEqual({
        quant: m.quant,
        filename: m.filename,
        size: m.size,
      });
    }
  });
});

describe('shell plan', () => {
  it('prints quoted assignments for run-gates.sh', () => {
    const text = renderShellPlan(shellPlan(resolveGates('mvp'), ['cpu']));
    expect(text).toContain(
      "GATES='download models cycles cold-load corrupt lifecycle'",
    );
    expect(text).toContain("DL_INTERRUPTIONS='20'");
    expect(text).toContain("COLD_LOAD_COUNT='10'");
    expect(text).toContain("BENCH_PASSES='5'");
  });

  it('exits 2 with a message on a bad gate', () => {
    const err: string[] = [];
    const code = runCli(
      ['plan', '--gates', 'nope', '--fixtures', FIXTURES_FILE],
      {out: () => undefined, err: s => err.push(s)},
    );
    expect(code).toBe(2);
    expect(err.join('')).toMatch(/unknown gate "nope"/);
  });

  it('prints one model line per provisioned model', () => {
    const out: string[] = [];
    const code = runCli(
      ['models', '--gates', 'bench', '--fixtures', FIXTURES_FILE],
      {out: s => out.push(s), err: () => undefined},
    );
    expect(code).toBe(0);
    const lines = out.join('').trim().split('\n');
    expect(lines).toHaveLength(fx.roles.benchmark.length);
    expect(lines[0].split('\t')).toHaveLength(4);
  });
});
