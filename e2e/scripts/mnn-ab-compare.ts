#!/usr/bin/env npx tsx
/** Compare one backend at a time. See docs/benchmarks/mnn-spike-s25.md. */
import {readFileSync} from 'node:fs';
import {GATE_PARAMS} from '../../scripts/s25/gates';
import {device} from '../fixtures/s25-models.json';
import type {BenchmarkRunReport} from './benchmark-compare';

const {bench, passes} = GATE_PARAMS.benchmark;
const backends = {cpu: 'cpu', gpu: 'opencl', hexagon: 'hexagon'} as const;

function requireEvidence(value: unknown, field: string): asserts value {
  if (!value) throw new Error('Missing or inconsistent evidence for ' + field);
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function median(samples: number[]) {
  return samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)];
}

function summarize(input: unknown, engine: 'llama.cpp' | 'mnn') {
  requireEvidence(input && typeof input === 'object', engine);
  const report = input as Record<string, unknown>;
  const {runs, crashes, ooms, thermal_pass, memory_metric} = report;
  requireEvidence(report.engine === engine, 'engine');
  requireEvidence(
    report.platform === 'android' &&
      report.device === device.name &&
      report.soc === device.soc,
    'Galaxy S25',
  );
  requireEvidence(
    typeof report.os_version === 'string' && report.os_version.trim(),
    'OS version',
  );
  requireEvidence(
    typeof report.workload_sha256 === 'string' &&
      /^[a-f0-9]{64}$/.test(report.workload_sha256),
    'workload',
  );
  const protocol = report.bench as Record<string, unknown> | undefined;
  requireEvidence(
    Object.entries(bench).every(([key, value]) => protocol?.[key] === value),
    'bench protocol',
  );
  requireEvidence(
    memory_metric === 'pss' || memory_metric === 'rss',
    'memory metric',
  );
  requireEvidence(
    typeof crashes === 'number' &&
      Number.isSafeInteger(crashes) &&
      crashes >= 0 &&
      typeof ooms === 'number' &&
      Number.isSafeInteger(ooms) &&
      ooms >= 0 &&
      typeof thermal_pass === 'boolean',
    'safety gates',
  );
  requireEvidence(Array.isArray(runs) && runs.length === passes, 'pass count');

  const pp: number[] = [];
  const tg: number[] = [];
  const times = new Set<number>();
  let peak = 0;
  let key: string | undefined;
  for (const row of runs as BenchmarkRunReport[]) {
    requireEvidence(
      row?.status === 'ok' && row.model_id === 'qwen3-4b',
      'completed Qwen3-4B run',
    );
    const {
      requested_backend,
      effective_backend,
      quant,
      settings_fingerprint,
      timestamp,
    } = row;
    requireEvidence(
      typeof requested_backend === 'string' &&
        Object.prototype.hasOwnProperty.call(backends, requested_backend) &&
        backends[requested_backend] === effective_backend,
      'effective backend',
    );
    requireEvidence(
      typeof quant === 'string' &&
        quant.trim() &&
        typeof settings_fingerprint === 'string' &&
        settings_fingerprint.trim(),
      'settings',
    );
    const identity = JSON.stringify([
      requested_backend,
      quant,
      settings_fingerprint,
    ]);
    key ??= identity;
    requireEvidence(key === identity, 'consistent settings across runs');
    requireEvidence(
      typeof timestamp === 'string' && Number.isFinite(Date.parse(timestamp)),
      'run timestamp',
    );
    times.add(Date.parse(timestamp));
    requireEvidence(
      positive(row.pp_avg) &&
        positive(row.tg_avg) &&
        positive(row.peak_memory_mb),
      'measured speed and memory',
    );
    pp.push(row.pp_avg);
    tg.push(row.tg_avg);
    peak = Math.max(peak, row.peak_memory_mb);
  }
  requireEvidence(times.size === passes, 'distinct runs');
  return {
    identity: JSON.stringify([
      report.os_version,
      report.workload_sha256,
      memory_metric,
      key,
    ]),
    backend: runs[0].effective_backend as string,
    memory_metric,
    metrics: {
      pp_avg: median(pp),
      tg_avg: median(tg),
      peak_memory_mb: peak,
      crashes,
      ooms,
      thermal_pass,
    },
  };
}

export function compareMnn(baseline: unknown, candidate: unknown) {
  const {
    identity,
    metrics: llama,
    backend,
    memory_metric,
  } = summarize(baseline, 'llama.cpp');
  const {identity: other, metrics: mnn} = summarize(candidate, 'mnn');
  requireEvidence(
    identity === other,
    'matching workload, OS, backend, settings and memory metric',
  );
  requireEvidence(
    !llama.crashes && !llama.ooms && llama.thermal_pass,
    'clean baseline',
  );

  const reasons: string[] = [];
  if (mnn.tg_avg < llama.tg_avg * 1.25 && mnn.pp_avg < llama.pp_avg * 2)
    reasons.push('speed');
  if (mnn.peak_memory_mb > llama.peak_memory_mb) reasons.push('memory');
  if (mnn.crashes) reasons.push('crash');
  if (mnn.ooms) reasons.push('oom');
  if (!mnn.thermal_pass) reasons.push('thermal');
  return {
    verdict: reasons.length ? 'NO-GO' : 'GO',
    reasons,
    backend,
    memory_metric,
    llama,
    mnn,
  };
}

if (require.main === module) {
  try {
    const files = process.argv.slice(2);
    if (files.length !== 2) throw new Error('Expected llama.json and mnn.json');
    const [baseline, candidate] = files.map(file =>
      JSON.parse(readFileSync(file, 'utf8')),
    );
    const result = compareMnn(baseline, candidate);
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.verdict === 'GO' ? 0 : 1;
  } catch {
    console.error(
      'Cannot compare reports. Check the two files against docs/benchmarks/mnn-spike-s25.md.',
    );
    process.exitCode = 2;
  }
}
