#!/usr/bin/env npx tsx
/** Compare matched S25 draft-off and draft-on runs. See speculative-pairs-s25.md. */
import {readFileSync} from 'node:fs';
import {GATE_PARAMS} from '../../scripts/s25/gates';
import {device} from '../fixtures/s25-models.json';

function requireField(condition: unknown, name: string): asserts condition {
  if (!condition) {
    throw new Error('Missing or inconsistent ' + name);
  }
}

function object(value: unknown) {
  requireField(
    value && typeof value === 'object' && !Array.isArray(value),
    'record',
  );
  return value as Record<string, unknown>;
}

function count(value: unknown, name: string) {
  requireField(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0,
    name,
  );
  return value;
}

function positive(value: unknown, name: string) {
  requireField(
    typeof value === 'number' && Number.isFinite(value) && value > 0,
    name,
  );
  return value;
}

function modelFilename(value: unknown) {
  return typeof value === 'string' && /^[a-z0-9_.+-]+\.gguf$/i.test(value);
}

const shared = [
  'build',
  'target',
  'effective_backend',
  'settings_fingerprint',
  'workload_sha256',
] as const;

function summarize(report: Record<string, unknown>, on: boolean) {
  requireField(report.device === device.slug, 'S25 device');
  for (const key of shared) {
    const field = report[key];
    requireField(typeof field === 'string' && field.trim(), key);
  }
  requireField(
    /^[0-9a-f]{64}$/.test(String(report.workload_sha256)),
    'workload digest',
  );
  requireField(
    [
      'cpu',
      'opencl',
      'hexagon',
      'cpu+opencl-partial',
      'cpu+hexagon-partial',
    ].includes(String(report.effective_backend)),
    'observed Android backend',
  );
  requireField(modelFilename(report.target), 'target filename');
  const targetBytes = count(report.target_bytes, 'target size');
  const draftBytes = count(report.draft_bytes, 'draft size');
  requireField(targetBytes > 0, 'target size');
  requireField(
    on
      ? modelFilename(report.draft) && draftBytes > 0
      : report.draft === null && draftBytes === 0,
    'draft identity',
  );
  const crashes = count(report.crashes, 'crash count');
  const ooms = count(report.ooms, 'OOM count');
  const {runs} = report;
  requireField(
    Array.isArray(runs) && runs.length === GATE_PARAMS.benchmark.passes,
    'pass count',
  );
  const samples = new Set<number>();
  const speeds: number[] = [];
  let total = 0;
  let accepted = 0;
  let peak = 0;
  let engaged = true;
  for (const input of runs) {
    const row = object(input);
    requireField(row.status === 'ok', 'completed pass');
    const time =
      typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
    requireField(Number.isFinite(time) && !samples.has(time), 'pass timestamp');
    samples.add(time);
    speeds.push(positive(row.tokens_per_second, 'decode rate'));
    peak = Math.max(peak, positive(row.peak_rss_mb, 'peak RSS'));
    const proposed = count(row.draft_tokens, 'draft tokens');
    const used = count(row.draft_tokens_accepted, 'accepted tokens');
    requireField(used <= proposed && (on || proposed === 0), 'draft counters');
    if (used === 0) engaged = false;
    total = count(total + proposed, 'total proposed tokens');
    accepted = count(accepted + used, 'total accepted tokens');
  }

  speeds.sort((a, b) => a - b);
  return {
    rate: speeds[Math.floor(speeds.length / 2)],
    safe: crashes === 0 && ooms === 0,
    engaged,
    acceptance: total ? (accepted / total) * 100 : 0,
    bytes: count(targetBytes + draftBytes, 'combined size'),
    peak,
  };
}

export function compareSpeculative(baseline: unknown, candidate: unknown) {
  const off = object(baseline);
  const on = object(candidate);
  const base = summarize(off, false);
  const pair = summarize(on, true);
  for (const key of [...shared, 'target_bytes']) {
    requireField(off[key] === on[key], key);
  }
  const speedup = (pair.rate / base.rate - 1) * 100;
  requireField(Number.isFinite(speedup), 'speedup');
  const reasons: string[] = [];
  if (!base.safe || !pair.safe) reasons.push('crash or OOM');
  if (!pair.engaged) reasons.push('a pass accepted no draft tokens');
  if (speedup <= 0) reasons.push('no median decode speedup');
  return {
    verdict: reasons.length ? 'FAIL' : 'PASS',
    reasons,
    target: on.target,
    draft: on.draft,
    total_bytes: pair.bytes,
    baseline_tok_s: base.rate,
    speculative_tok_s: pair.rate,
    acceptance_pct: pair.acceptance,
    speedup_pct: speedup,
    baseline_peak_rss_mb: base.peak,
    peak_rss_mb: pair.peak,
  };
}

if (require.main === module) {
  try {
    const paths = process.argv.slice(2);
    if (paths.length !== 2)
      throw new Error('Usage: speculative-compare.ts off.json on.json');
    const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
    const result = compareSpeculative(read(paths[0]), read(paths[1]));
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.verdict === 'PASS' ? 0 : 1;
  } catch (error) {
    // File and parse errors may contain private paths or raw file contents.
    console.error(
      error instanceof Error &&
        /^(Missing or inconsistent |Usage: )/.test(error.message)
        ? error.message
        : 'Cannot read both comparison reports as JSON',
    );
    process.exitCode = 2;
  }
}
