import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {compareSpeculative} from '../speculative-compare';

function report(on: boolean) {
  return {
    device: 'galaxy-s25-sm8750',
    build: 'test-build',
    target: 'target.gguf',
    target_bytes: 1000,
    draft: on ? 'draft.gguf' : null,
    draft_bytes: on ? 200 : 0,
    effective_backend: 'cpu',
    settings_fingerprint: 'test-settings',
    workload_sha256: 'a'.repeat(64),
    crashes: 0,
    ooms: 0,
    runs: [10, 11, 9, 10, 8].map((speed, i) => ({
      status: 'ok',
      timestamp: new Date(100000 + i * 1000).toISOString(),
      tokens_per_second: speed * (on ? 1.25 : 1),
      draft_tokens: on ? 10 * (i + 1) : 0,
      draft_tokens_accepted: on ? 6 : 0,
      peak_rss_mb: 200 + i,
    })),
  };
}

test('compares median throughput, total acceptance and peak RSS', () => {
  const result = compareSpeculative(report(false), report(true));
  assert.equal(result.verdict, 'PASS');
  assert.equal(result.baseline_tok_s, 10);
  assert.equal(result.speculative_tok_s, 12.5);
  assert.equal(result.speedup_pct, 25);
  assert.equal(result.acceptance_pct, 20);
  assert.equal(result.peak_rss_mb, 204);
  assert.equal(result.total_bytes, 1200);
});

test('a tie or a lone fast pass cannot qualify a pair', () => {
  const on = report(true);
  on.runs.forEach(row => {
    row.tokens_per_second = 10;
  });
  on.runs[0].tokens_per_second = 100;
  assert.equal(compareSpeculative(report(false), on).verdict, 'FAIL');
  on.runs.forEach(row => {
    row.tokens_per_second = 9;
  });
  assert.equal(compareSpeculative(report(false), on).verdict, 'FAIL');
});

test('fails on no engagement, no acceptance, crashes or OOMs', () => {
  const off = report(false);
  for (const change of [{crashes: 1}, {ooms: 1}]) {
    assert.equal(
      compareSpeculative(off, {...report(true), ...change}).verdict,
      'FAIL',
    );
    assert.equal(
      compareSpeculative({...off, ...change}, report(true)).verdict,
      'FAIL',
    );
  }
  const on = report(true);
  on.runs[1].draft_tokens_accepted = 0;
  assert.equal(compareSpeculative(off, on).verdict, 'FAIL');
  on.runs[1].draft_tokens = 0;
  assert.equal(compareSpeculative(off, on).verdict, 'FAIL');
});

test('rejects incompatible devices, targets, settings and workloads', () => {
  for (const change of [
    {device: 'emulator'},
    {build: 'other'},
    {target: 'other.gguf'},
    {target_bytes: 500},
    {effective_backend: 'opencl'},
    {settings_fingerprint: 'different'},
    {workload_sha256: 'b'.repeat(64)},
    {draft: null},
    {draft_bytes: 0},
    {crashes: undefined},
    {ooms: -1},
  ]) {
    assert.throws(() =>
      compareSpeculative(report(false), {...report(true), ...change}),
    );
  }
  assert.throws(() => compareSpeculative(report(true), report(true)));
});

test('cannot certify an unknown backend or echo local file paths', () => {
  for (const field of [
    {effective_backend: 'unknown'},
    {target: 'models/target.gguf'},
    {target: 'broken.bin'},
  ]) {
    assert.throws(() =>
      compareSpeculative(
        {...report(false), ...field},
        {...report(true), ...field},
      ),
    );
  }
  assert.throws(() =>
    compareSpeculative(report(false), {
      ...report(true),
      draft: 'models/draft.gguf',
    }),
  );
});

test('rejects incomplete runs, duplicate samples and impossible counters', () => {
  const off = report(false);
  for (const change of [
    {status: 'skipped'},
    {tokens_per_second: Infinity},
    {peak_rss_mb: null},
    {draft_tokens: -2},
    {draft_tokens_accepted: 11},
    {draft_tokens_accepted: 1.5},
  ]) {
    const on = report(true);
    Object.assign(on.runs[0], change);
    assert.throws(() => compareSpeculative(off, on));
  }
  const repeated = report(true);
  repeated.runs[0] = repeated.runs[1];
  assert.throws(() => compareSpeculative(off, repeated));
  assert.throws(() => compareSpeculative(off, {...report(true), runs: []}));
  off.runs[0].draft_tokens = 1;
  assert.throws(() => compareSpeculative(off, report(true)));
});

test('CLI distinguishes a failed comparison from an unreadable report', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pair-test-'));
  try {
    const base = join(dir, 'off.json');
    const candidate = join(dir, 'on.json');
    writeFileSync(base, JSON.stringify(report(false)));
    const run = (contents: string) => {
      writeFileSync(candidate, contents);
      return spawnSync(
        process.execPath,
        [
          require.resolve('tsx/cli'),
          join(__dirname, '../speculative-compare.ts'),
          base,
          candidate,
        ],
        {encoding: 'utf8'},
      );
    };
    const pass = run(JSON.stringify(report(true)));
    assert.equal(pass.status, 0, pass.stderr);
    assert.equal(JSON.parse(pass.stdout).verdict, 'PASS');
    assert.equal(run(JSON.stringify({...report(true), crashes: 1})).status, 1);
    const bad = run('private fixture text');
    assert.equal(bad.status, 2);
    assert.equal(bad.stdout, '');
    assert.doesNotMatch(bad.stderr, /private fixture/);
  } finally {
    rmSync(dir, {recursive: true});
  }
});
