import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {compareMnn} from '../mnn-ab-compare';

function report(engine = 'mnn', row = {}) {
  return {
    engine,
    platform: 'android',
    device: 'Samsung Galaxy S25',
    soc: 'Snapdragon 8 Elite (SM8750) / Adreno 830',
    os_version: '16',
    workload_sha256: 'a'.repeat(64),
    bench: {pp: 512, tg: 128, pl: 1, nr: 1},
    memory_metric: 'pss',
    crashes: 0,
    ooms: 0,
    thermal_pass: true,
    runs: Array.from({length: 5}, (_, i) => ({
      timestamp: new Date(100000 * i).toISOString(),
      status: 'ok',
      model_id: 'qwen3-4b',
      quant: 'q4_0',
      requested_backend: 'gpu',
      effective_backend: 'opencl',
      settings_fingerprint: 'app-default',
      pp_avg: 200,
      tg_avg: engine === 'mnn' ? 25 : 20,
      peak_memory_mb: 3000,
      ...row,
    })),
  };
}

const base = report('llama.cpp');

test('accepts either exact speed threshold with no extra memory', () => {
  assert.equal(compareMnn(base, report()).verdict, 'GO');
  const prefill = report('mnn', {
    tg_avg: 20,
    pp_avg: 400,
    peak_memory_mb: 2999,
  });
  assert.equal(compareMnn(base, prefill).verdict, 'GO');
  const below = report('mnn', {tg_avg: 24.9999, pp_avg: 399.9999});
  assert.equal(compareMnn(base, below).verdict, 'NO-GO');
});

test('uses medians for speed but the highest memory measurement', () => {
  const current = report('mnn', {tg_avg: 21});
  current.runs[0].tg_avg = 100;
  assert.equal(compareMnn(base, current).verdict, 'NO-GO');
  current.runs[1].tg_avg = current.runs[2].tg_avg = 25;
  const result = compareMnn(base, current);
  assert.equal(result.verdict, 'GO');
  assert.equal(result.mnn.tg_avg, 25);
  current.runs[4].peak_memory_mb++;
  assert.deepEqual(compareMnn(base, current).reasons, ['memory']);
});

for (const patch of [{crashes: 1}, {ooms: 1}, {thermal_pass: false}]) {
  test('rejects a safety regression in ' + Object.keys(patch)[0], () => {
    assert.equal(compareMnn(base, {...report(), ...patch}).verdict, 'NO-GO');
  });
}

test('rejects missing or mismatched evidence instead of making a decision', () => {
  const candidate = report();
  for (const patch of [
    {engine: 'llama.cpp'},
    {platform: 'ios'},
    {device: 'other'},
    {soc: null},
    {os_version: '15'},
    {bench: {...base.bench, pp: 128}},
    {workload_sha256: 'b'.repeat(64)},
    {memory_metric: 'rss'},
    {crashes: null},
    {ooms: -1},
    {thermal_pass: 'true'},
    {runs: []},
    {runs: candidate.runs.slice(1)},
    {runs: Array(5).fill(candidate.runs[0])},
  ]) {
    assert.throws(() => compareMnn(base, {...candidate, ...patch}));
  }
  for (const row of [
    {tg_avg: 0},
    {pp_avg: NaN},
    {peak_memory_mb: null},
    {peak_memory_mb: '1'},
    {status: 'skipped'},
    {effective_backend: 'cpu'},
    {model_id: 'other'},
    {settings_fingerprint: 'tuned'},
    {quant: 'q8_0'},
  ]) {
    const invalid = report();
    Object.assign(invalid.runs[3], row);
    assert.throws(() => compareMnn(base, invalid));
  }
  assert.throws(() => compareMnn({...base, crashes: 1}, candidate));
});

test('CLI distinguishes GO, NO-GO and invalid files without echoing inputs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mnn-test-'));
  try {
    const baseline = join(dir, 'base.json');
    const candidate = join(dir, 'candidate.json');
    writeFileSync(baseline, JSON.stringify(base));
    const run = (contents: string) => {
      writeFileSync(candidate, contents);
      return spawnSync(
        process.execPath,
        [
          require.resolve('tsx/cli'),
          join(__dirname, '../mnn-ab-compare.ts'),
          baseline,
          candidate,
        ],
        {encoding: 'utf8'},
      );
    };
    const pass = run(JSON.stringify(report()));
    assert.equal(pass.status, 0, pass.stderr);
    assert.equal(JSON.parse(pass.stdout).verdict, 'GO');
    const fail = run(JSON.stringify({...report(), ooms: 1}));
    assert.equal(fail.status, 1);
    assert.equal(JSON.parse(fail.stdout).verdict, 'NO-GO');
    const invalid = run('private input is not JSON');
    assert.equal(invalid.status, 2);
    assert.equal(invalid.stdout, '');
    assert.doesNotMatch(invalid.stderr, /private input/);
  } finally {
    rmSync(dir, {recursive: true});
  }
});
