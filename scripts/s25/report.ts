/**
 * Galaxy S25 gate report builder.
 *
 * `run-gates.sh` only collects evidence; every pass/fail decision lives here.
 * It reads one run directory:
 *
 *   run.env                       KEY=VALUE lines (device, app id, gates, ...)
 *   fixtures.json                 copy of e2e/fixtures/s25-models.json
 *   gates/<gate>/attempts.tsv     attempt, case, wait, report, sha256, note
 *   gates/<gate>/reports/*.json   benchmark-runner reports pulled per attempt
 *   gates/<gate>/crash.log        `adb logcat -b crash -d` after the gate
 *   gates/offline/sockets.log     the app's sockets, see offline.ts
 *   gates/<gate>/skipped          reason, when the script could not run it
 *
 * and turns it into one JSON and one Markdown report with pass, fail or
 * not_run per gate. A gate with missing or short evidence never passes.
 *
 * Erasable TypeScript only (runs under Node type stripping, see gates.ts).
 */

import * as fs from 'fs';
import * as path from 'path';

import {
  checkPlatforms,
  compareReports,
} from '../../e2e/scripts/benchmark-compare.ts';
import type {
  BenchmarkMatrixReport,
  BenchmarkRunReport,
} from '../../e2e/scripts/benchmark-compare.ts';
import {
  GATE_IDS,
  GATE_PARAMS,
  GATE_TITLES,
  modelByKey,
  modelsForGates,
  parseFixtures,
} from './gates.ts';
import type {Backend, BenchParams, GateId, S25Fixtures} from './gates.ts';
import {findOutboundSockets, isListening, parseSamples} from './offline.ts';

export type GateStatus = 'pass' | 'fail' | 'not_run';

export interface Attempt {
  attempt: number;
  case: string;
  /** What the script saw: complete | error | timeout | died | interrupted |
   * done | failed. */
  wait: string;
  report: string | null;
  sha256: string | null;
  note: string | null;
}

export interface RunnerRow {
  model_id: string;
  quant: string;
  requested_backend: Backend;
  effective_backend: string;
  pp_avg: number | null;
  tg_avg: number | null;
  wall_ms: number;
  init_ms?: number;
  peak_memory_mb: number | null;
  status: 'ok' | 'skipped' | 'failed';
  error?: string;
  reason?: string;
  timestamp: string;
}

export interface RunnerReport {
  version?: string;
  platform?: string;
  timestamp?: string;
  bench?: BenchParams;
  outcome?: string;
  runs: RunnerRow[];
}

export interface GateEvidence {
  attempts: Attempt[];
  /** Pulled reports by file name; null when the file is unreadable. */
  reports: Record<string, RunnerReport | null>;
  crashLog: string | null;
  socketLog: string | null;
  skipped: string | null;
}

export interface RunEvidence {
  env: Record<string, string>;
  fixtures: S25Fixtures;
  gates: Partial<Record<GateId, GateEvidence>>;
}

export interface GateResult {
  id: GateId;
  title: string;
  status: GateStatus;
  summary: string;
  problems: string[];
  metrics: Record<string, number | string | null>;
}

export interface BenchmarkCell {
  model_id: string;
  quant: string;
  backend: Backend;
  samples: number;
  pp_samples: number[];
  tg_samples: number[];
  pp_median: number | null;
  tg_median: number | null;
  effective_backend: string;
}

export interface GateReport {
  version: '1';
  overall: 'pass' | 'fail';
  generated_at: string;
  device: {
    name: string;
    model: string | null;
    soc: string;
    android: string | null;
    sdk: string | null;
  };
  app_id: string | null;
  commit: string | null;
  llama_rn_version: string | null;
  apk_sha256: string | null;
  started_at: string | null;
  finished_at: string | null;
  gates: GateResult[];
  benchmark?: {
    bench: BenchParams;
    cells: BenchmarkCell[];
    baseline: string;
    baseline_pass: boolean | null;
    flagged: string[];
  };
}

// ---------------------------------------------------------------- loading

/** Parses `KEY=VALUE` lines; blank lines and `#` comments are ignored. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) {
      out[m[1]] = m[2];
    }
  }
  return out;
}

const dash = (s: string | undefined): string | null =>
  s === undefined || s === '' || s === '-' ? null : s;

/** Parses attempts.tsv (no header; `-` marks an empty column). */
export function parseAttempts(text: string): Attempt[] {
  const out: Attempt[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith('#')) {
      continue;
    }
    const [n, kase, wait, report, sha, ...note] = line.split('\t');
    out.push({
      attempt: Number(n),
      case: kase ?? '',
      wait: wait ?? '',
      report: dash(report),
      sha256: dash(sha)?.toLowerCase() ?? null,
      note: dash(note.join('\t')),
    });
  }
  return out;
}

function readIfExists(file: string): string | null {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

export function loadGateEvidence(dir: string): GateEvidence {
  const attempts = parseAttempts(
    readIfExists(path.join(dir, 'attempts.tsv')) ?? '',
  );
  const reports: Record<string, RunnerReport | null> = {};
  for (const a of attempts) {
    if (a.report && !(a.report in reports)) {
      const raw = readIfExists(path.join(dir, 'reports', a.report));
      try {
        const parsed = raw === null ? null : JSON.parse(raw);
        reports[a.report] =
          parsed && Array.isArray(parsed.runs)
            ? (parsed as RunnerReport)
            : null;
      } catch {
        reports[a.report] = null;
      }
    }
  }
  return {
    attempts,
    reports,
    crashLog: readIfExists(path.join(dir, 'crash.log')),
    socketLog: readIfExists(path.join(dir, 'sockets.log')),
    skipped: readIfExists(path.join(dir, 'skipped'))?.trim() || null,
  };
}

export function loadRunEvidence(dir: string): RunEvidence {
  const envText = readIfExists(path.join(dir, 'run.env'));
  if (envText === null) {
    throw new Error(`no run.env in ${dir}`);
  }
  const fxText = readIfExists(path.join(dir, 'fixtures.json'));
  if (fxText === null) {
    throw new Error(`no fixtures.json in ${dir}`);
  }
  const gates: Partial<Record<GateId, GateEvidence>> = {};
  for (const g of GATE_IDS) {
    const gdir = path.join(dir, 'gates', g);
    if (fs.existsSync(gdir)) {
      gates[g] = loadGateEvidence(gdir);
    }
  }
  return {
    env: parseEnv(envText),
    fixtures: parseFixtures(JSON.parse(fxText)),
    gates,
  };
}

// ---------------------------------------------------------------- helpers

export function median(values: number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const v = s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  return Math.round(v * 100) / 100;
}

/**
 * Counts crashes of `appId` in a `logcat -b crash` dump. Native crashes are
 * tombstone headers (`>>> <app> <<<`); Java crashes are `Process: <app>,`
 * lines under `FATAL EXCEPTION`. Other apps' crashes are ignored.
 */
export function countCrashes(
  log: string | null,
  appId: string,
): {native: number; java: number} {
  if (!log) {
    return {native: 0, java: 0};
  }
  let native = 0;
  let java = 0;
  for (const line of log.split(/\r?\n/)) {
    if (line.includes(`>>> ${appId} <<<`)) {
      native++;
    } else if (line.includes(`Process: ${appId},`)) {
      java++;
    }
  }
  return {native, java};
}

const LOGCAT_THREADTIME = /^\S+\s+\S+\s+(\d+)\s+\d+\s+[VDIWEFA]\s/;

/**
 * Keeps only this app's crashes from a `logcat -b crash -v threadtime` dump,
 * so the uploaded evidence carries no other app's data. Lines are grouped by
 * the logging pid (one crash_dump pid per tombstone, the app's own pid for
 * a Java crash); a group is kept when it names the app. Lines in another
 * format are kept only when they name the app.
 */
export function filterCrashLog(log: string, appId: string): string {
  const groups = new Map<string, string[]>();
  const loose: string[] = [];
  for (const line of log.split(/\r?\n/)) {
    const m = LOGCAT_THREADTIME.exec(line);
    if (m) {
      const g = groups.get(m[1]) ?? [];
      g.push(line);
      groups.set(m[1], g);
    } else if (line.includes(appId)) {
      loose.push(line);
    }
  }
  const kept = [...groups.values()]
    .filter(g =>
      g.some(
        l => l.includes(`>>> ${appId} <<<`) || l.includes(`Process: ${appId},`),
      ),
    )
    .flat()
    .concat(loose);
  return kept.length ? kept.join('\n') + '\n' : '';
}

const okRows = (r: RunnerReport | null | undefined) =>
  (r?.runs ?? []).filter(x => x.status === 'ok');

function reportOf(ev: GateEvidence, a: Attempt | undefined) {
  return a?.report ? (ev.reports[a.report] ?? null) : null;
}

function firstError(r: RunnerReport | null): string {
  const bad = (r?.runs ?? []).find(x => x.status !== 'ok');
  return bad ? String(bad.error ?? bad.reason ?? bad.status).slice(0, 160) : '';
}

/** Checks that apply to every gate: evidence present, no crash. */
function baseChecks(
  ev: GateEvidence,
  appId: string,
  problems: string[],
  metrics: GateResult['metrics'],
) {
  if (ev.crashLog === null) {
    problems.push('no crash log was collected');
  }
  const c = countCrashes(ev.crashLog, appId);
  metrics.native_crashes = c.native;
  metrics.java_crashes = c.java;
  if (c.native > 0) {
    problems.push(`${c.native} native crash(es) in logcat`);
  }
  if (c.java > 0) {
    problems.push(`${c.java} Java crash(es) in logcat`);
  }
  const died = ev.attempts.filter(a => a.wait === 'died').length;
  if (died > 0) {
    problems.push(`app process died during ${died} attempt(s)`);
  }
}

function result(
  id: GateId,
  problems: string[],
  okSummary: string,
  metrics: GateResult['metrics'],
): GateResult {
  return {
    id,
    title: GATE_TITLES[id],
    status: problems.length ? 'fail' : 'pass',
    summary: problems.length ? problems[0] : okSummary,
    problems,
    metrics,
  };
}

function notRun(id: GateId, reason: string): GateResult {
  return {
    id,
    title: GATE_TITLES[id],
    status: 'not_run',
    summary: reason,
    problems: [reason],
    metrics: {},
  };
}

// ---------------------------------------------------------------- gates

function evalModels(run: RunEvidence, ev: GateEvidence, appId: string) {
  const problems: string[] = [];
  const metrics: GateResult['metrics'] = {};
  const selected = selectedGates(run.env);
  const models = modelsForGates(run.fixtures, selected);
  const prov = ev.attempts.find(a => a.case === 'provision');
  if (!prov) {
    return notRun('models', 'the provisioning run did not start');
  }
  const report = reportOf(ev, prov);
  if (prov.wait !== 'complete' || !report) {
    problems.push(`provisioning run ended "${prov.wait}" without a report`);
  }
  for (const m of models) {
    const row = report?.runs.find(
      r => r.model_id === m.id && r.quant === m.quant,
    );
    if (report && (!row || row.status !== 'ok')) {
      problems.push(
        `${m.key} did not load: ${row ? (row.error ?? row.status) : 'no row'}`,
      );
    }
    const sha = ev.attempts.find(a => a.case === `model:${m.key}`)?.sha256;
    if (!sha) {
      problems.push(`${m.key}: no SHA-256 read from the phone`);
    } else if (sha !== m.sha256) {
      problems.push(`${m.key}: SHA-256 on the phone does not match the pin`);
    }
  }
  metrics.models = models.length;
  baseChecks(ev, appId, problems, metrics);
  return result(
    'models',
    problems,
    `${models.length} model(s) loaded and match their pinned SHA-256`,
    metrics,
  );
}

export function benchmarkCells(
  fx: S25Fixtures,
  backends: Backend[],
  reports: Array<RunnerReport | null>,
): BenchmarkCell[] {
  const cells: BenchmarkCell[] = [];
  for (const key of fx.roles.benchmark) {
    const m = modelByKey(fx, key);
    for (const backend of backends) {
      const rows = reports
        .filter((r): r is RunnerReport => r !== null)
        .map(r =>
          r.runs.find(
            x =>
              x.model_id === m.id &&
              x.quant === m.quant &&
              x.requested_backend === backend,
          ),
        )
        .filter((x): x is RunnerRow => Boolean(x) && x!.status === 'ok');
      const pp = rows.map(r => r.pp_avg).filter((v): v is number => v != null);
      const tg = rows.map(r => r.tg_avg).filter((v): v is number => v != null);
      const effective = rows.map(r => r.effective_backend);
      const mode =
        effective
          .slice()
          .sort(
            (a, b) =>
              effective.filter(v => v === b).length -
              effective.filter(v => v === a).length,
          )[0] ?? 'unknown';
      cells.push({
        model_id: m.id,
        quant: m.quant,
        backend,
        samples: rows.length,
        pp_samples: pp,
        tg_samples: tg,
        pp_median: median(pp),
        tg_median: median(tg),
        effective_backend: mode,
      });
    }
  }
  return cells;
}

/** The medians as a canonical benchmark report (the baseline file shape that
 * e2e/scripts/benchmark-compare.ts and merge-bench-reports.ts read). */
export function medianReport(
  run: RunEvidence,
  cells: BenchmarkCell[],
): BenchmarkMatrixReport {
  const runs: BenchmarkRunReport[] = cells.map(c => ({
    model_id: c.model_id,
    quant: c.quant,
    requested_backend: c.backend,
    effective_backend:
      c.effective_backend as BenchmarkRunReport['effective_backend'],
    pp_avg: c.pp_median,
    tg_avg: c.tg_median,
    wall_ms: 0,
    peak_memory_mb: null,
    status: c.samples > 0 ? 'ok' : 'failed',
    timestamp: run.env.FINISHED_AT || run.env.STARTED_AT || '',
    settings_fingerprint: 'app-default',
    settings_overrides: {},
  }));
  return {
    version: '1.1',
    device: run.fixtures.device.name,
    soc: run.fixtures.device.soc,
    commit: run.env.COMMIT || 'unknown',
    llama_rn_version: run.env.LLAMA_RN_VERSION || 'unknown',
    platform: 'android',
    os_version: run.env.ANDROID_RELEASE || 'unknown',
    timestamp: run.env.FINISHED_AT || run.env.STARTED_AT || '',
    preseeded: false,
    bench: {...GATE_PARAMS.benchmark.bench},
    runs,
  };
}

function evalBenchmark(
  run: RunEvidence,
  ev: GateEvidence,
  appId: string,
  baseline: BenchmarkMatrixReport | null,
  baselineName: string,
): {
  gate: GateResult;
  section: GateReport['benchmark'];
  median: BenchmarkMatrixReport;
} {
  const p = GATE_PARAMS.benchmark;
  const problems: string[] = [];
  const metrics: GateResult['metrics'] = {};
  const passes = ev.attempts.filter(a => a.case === 'pass');
  const reports = passes.map(a => reportOf(ev, a));
  if (passes.length < p.passes) {
    problems.push(`only ${passes.length} of ${p.passes} passes ran`);
  }
  passes.forEach((a, i) => {
    if (a.wait !== 'complete' || !reports[i]) {
      problems.push(`pass ${a.attempt} ended "${a.wait}"`);
    }
  });
  const backends = selectedBackends(run.env);
  const cells = benchmarkCells(run.fixtures, backends, reports);
  for (const c of cells) {
    if (c.samples < p.passes) {
      problems.push(
        `${c.model_id} ${c.quant} ${c.backend}: ${c.samples} of ${p.passes} runs ok`,
      );
    }
  }
  const med = medianReport(run, cells);
  let baselinePass: boolean | null = null;
  const flagged: string[] = [];
  if (baseline) {
    const platformError = checkPlatforms(baseline, med);
    if (platformError) {
      problems.push(platformError);
      baselinePass = false;
    } else {
      const cmp = compareReports(baseline, med, {pct: p.regressionPct});
      baselinePass = cmp.pass;
      for (const r of cmp.rows.filter(x => x.flagged)) {
        flagged.push(`${r.key}: ${r.flags.join(', ')}`);
      }
      for (const k of cmp.missing_in_current) {
        flagged.push(`${k}: in the baseline but not in this run`);
      }
      if (cmp.bench_protocol_mismatch) {
        flagged.push('bench protocol differs from the baseline');
      }
      if (!cmp.pass) {
        problems.push(
          `${flagged.length} regression(s) against ${baselineName}`,
        );
      }
    }
  }
  metrics.passes = passes.length;
  metrics.cells = cells.length;
  baseChecks(ev, appId, problems, metrics);
  const gate = result(
    'benchmark',
    problems,
    `${cells.length} cell(s) x ${p.passes} runs ok; ${
      baseline ? `no regression against ${baselineName}` : 'no baseline yet'
    }`,
    metrics,
  );
  return {
    gate,
    median: med,
    section: {
      bench: {...p.bench},
      cells,
      baseline: baseline ? baselineName : 'none',
      baseline_pass: baselinePass,
      flagged,
    },
  };
}

function evalCycles(ev: GateEvidence, appId: string): GateResult {
  const p = GATE_PARAMS.cycles;
  const expected = p.entries * p.backends.length;
  const problems: string[] = [];
  const metrics: GateResult['metrics'] = {expected};
  const a = ev.attempts.find(x => x.case === 'cycles');
  if (!a) {
    return notRun('cycles', 'the cycle run did not start');
  }
  const r = reportOf(ev, a);
  const ok = okRows(r).length;
  metrics.ok_cycles = ok;
  if (a.wait !== 'complete' || r?.outcome !== 'complete') {
    problems.push(`cycle run ended "${a.wait}" after ${ok} ok cycle(s)`);
  }
  if (ok < expected) {
    const err = firstError(r);
    problems.push(
      `${ok} of ${expected} cycles ok${err ? `; first error: ${err}` : ''}`,
    );
  }
  baseChecks(ev, appId, problems, metrics);
  return result('cycles', problems, `${ok} of ${expected} cycles ok`, metrics);
}

function evalDownload(
  run: RunEvidence,
  ev: GateEvidence,
  appId: string,
): GateResult {
  const want = GATE_PARAMS.download.interruptions;
  const m = modelByKey(run.fixtures, run.fixtures.roles.download);
  const problems: string[] = [];
  const metrics: GateResult['metrics'] = {wanted: want};
  const interrupts = ev.attempts.filter(a => a.case === 'interrupt');
  if (interrupts.length === 0) {
    return notRun('download', 'no interruption was attempted');
  }
  const hit = interrupts.filter(a => a.note === 'downloading').length;
  metrics.interruptions = hit;
  if (hit < want) {
    problems.push(
      `only ${hit} of ${want} interruptions hit an active download`,
    );
  }
  const fin = ev.attempts.find(a => a.case === 'final');
  const r = reportOf(ev, fin);
  if (!fin || fin.wait !== 'complete' || okRows(r).length !== 1) {
    problems.push(
      `the final download did not finish and load (${fin?.wait ?? 'not run'}${
        r ? `; ${firstError(r)}` : ''
      })`,
    );
  }
  if (fin && fin.sha256 !== m.sha256) {
    problems.push('the downloaded file does not match its pinned SHA-256');
  }
  baseChecks(ev, appId, problems, metrics);
  return result(
    'download',
    problems,
    `${hit} interruptions, then a verified download that loads`,
    metrics,
  );
}

function evalCorrupt(
  run: RunEvidence,
  ev: GateEvidence,
  appId: string,
): GateResult {
  const m = modelByKey(run.fixtures, run.fixtures.roles.corrupt);
  const problems: string[] = [];
  const metrics: GateResult['metrics'] = {};
  const cases = GATE_PARAMS.corrupt.cases;
  if (!ev.attempts.length) {
    return notRun('corrupt', 'no corrupt file was tried');
  }
  for (const kase of cases) {
    const a = ev.attempts.find(x => x.case === kase);
    if (!a) {
      problems.push(`${kase}: not tried`);
      metrics[kase] = 'not tried';
      continue;
    }
    const mutated = /^mutated=([0-9a-f]{64})$/.exec(a.note ?? '')?.[1];
    if (!mutated || mutated === m.sha256) {
      problems.push(`${kase}: the file was not changed on the phone`);
      metrics[kase] = 'not changed';
      continue;
    }
    const r = reportOf(ev, a);
    const row = r?.runs[0];
    if (a.wait === 'timeout' || !row) {
      problems.push(`${kase}: no result (${a.wait})`);
      metrics[kase] = 'no result';
    } else if (row.status !== 'ok') {
      metrics[kase] = 'rejected';
    } else if (a.sha256 === m.sha256) {
      // The app threw the bad file away and loaded a verified download.
      metrics[kase] = 'replaced';
    } else {
      problems.push(`${kase}: the changed file loaded`);
      metrics[kase] = 'loaded';
    }
  }
  baseChecks(ev, appId, problems, metrics);
  return result(
    'corrupt',
    problems,
    `${cases.length} changed files were rejected or replaced`,
    metrics,
  );
}

function evalColdLoad(ev: GateEvidence, appId: string): GateResult {
  const want = GATE_PARAMS['cold-load'].count;
  const problems: string[] = [];
  const metrics: GateResult['metrics'] = {wanted: want};
  const tries = ev.attempts.filter(a => a.case === 'cold');
  if (tries.length === 0) {
    return notRun('cold-load', 'no cold load was attempted');
  }
  const good: RunnerRow[] = [];
  for (const a of tries) {
    const r = reportOf(ev, a);
    const row = okRows(r)[0];
    if (a.wait === 'complete' && row && (row.tg_avg ?? 0) > 0) {
      good.push(row);
    } else {
      problems.push(
        `cold load ${a.attempt} failed (${a.wait}${
          r ? `; ${firstError(r)}` : ''
        })`,
      );
    }
  }
  if (tries.length < want) {
    problems.unshift(`only ${tries.length} of ${want} cold loads ran`);
  }
  metrics.ok = good.length;
  metrics.init_ms_median = median(
    good.map(r => r.init_ms).filter((v): v is number => v != null),
  );
  metrics.tg_median = median(
    good.map(r => r.tg_avg).filter((v): v is number => v != null),
  );
  baseChecks(ev, appId, problems, metrics);
  return result(
    'cold-load',
    problems,
    `${good.length}/${want} cold loads generated text`,
    metrics,
  );
}

function evalLifecycle(ev: GateEvidence, appId: string): GateResult {
  const p = GATE_PARAMS.lifecycle;
  const problems: string[] = [];
  const metrics: GateResult['metrics'] = {};
  const a = ev.attempts.find(x => x.case === 'run');
  if (!a) {
    return notRun('lifecycle', 'the lifecycle run did not start');
  }
  for (const e of p.events) {
    const done = ev.attempts.find(x => x.case === e);
    metrics[e] = done?.wait ?? 'not run';
    if (done?.wait !== 'done') {
      problems.push(`${e} step ${done ? `"${done.wait}"` : 'did not run'}`);
    }
  }
  const r = reportOf(ev, a);
  const ok = okRows(r).length;
  metrics.ok_cells = ok;
  if (a.wait !== 'complete' || r?.outcome !== 'complete') {
    problems.push(`the run ended "${a.wait}" after ${ok} ok cell(s)`);
  }
  if (ok < p.cells) {
    const err = firstError(r);
    problems.push(
      `${ok} of ${p.cells} cells ok${err ? `; first error: ${err}` : ''}`,
    );
  }
  baseChecks(ev, appId, problems, metrics);
  return result(
    'lifecycle',
    problems,
    `run survived going to the background and screen-off; ${ok}/${p.cells} cells ok`,
    metrics,
  );
}

function evalOffline(ev: GateEvidence, appId: string): GateResult {
  const p = GATE_PARAMS.offline;
  if (ev.attempts.length === 0) {
    return notRun('offline', 'no feature was used in airplane mode');
  }
  const problems: string[] = [];
  const metrics: GateResult['metrics'] = {};
  const samples = parseSamples(ev.socketLog ?? '');
  const outbound = findOutboundSockets(samples);
  metrics.samples = samples.length;
  metrics.outbound_sockets = outbound.length;
  for (const o of outbound) {
    problems.push(`${o.step}: outbound ${o.protocol} socket to ${o.remote}`);
  }
  for (const step of p.steps) {
    const a = ev.attempts.find(x => x.case === step);
    metrics[step] = a?.wait ?? 'not run';
    if (a?.wait !== 'done') {
      problems.push(`${step} ${a ? `"${a.wait}"` : 'did not run'}`);
    }
    const own = samples.filter(s => s.step === step);
    const complete = own.filter(s => s.complete).length;
    if (complete < own.length) {
      problems.push(
        `${step}: ${own.length - complete} socket sample(s) are incomplete`,
      );
    }
    if (complete < p.minSamplesPerStep) {
      problems.push(
        `${step}: ${complete} of ${p.minSamplesPerStep} socket samples`,
      );
    }
    if (own.some(s => !s.airplane)) {
      problems.push(`${step}: airplane mode was not on the whole time`);
    }
  }
  // The local server must have been up, else the step proves nothing.
  if (!samples.some(s => s.step === 'api' && s.sockets.some(isListening))) {
    problems.push('api: the app listened on no port');
  }
  baseChecks(ev, appId, problems, metrics);
  return result(
    'offline',
    problems,
    `${p.steps.length} features used, 0 outbound sockets in ${samples.length} samples`,
    metrics,
  );
}

// ---------------------------------------------------------------- build

function selectedGates(env: Record<string, string>): GateId[] {
  const names = (env.GATES ?? '').split(/[\s,]+/).filter(Boolean);
  return GATE_IDS.filter(g => names.includes(g));
}

function selectedBackends(env: Record<string, string>): Backend[] {
  return (env.BACKENDS ?? 'cpu,gpu')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean) as Backend[];
}

export interface BuildOptions {
  baseline?: BenchmarkMatrixReport | null;
  baselineName?: string;
  now?: string;
}

export function buildReport(
  run: RunEvidence,
  opts: BuildOptions = {},
): {report: GateReport; median: BenchmarkMatrixReport | null} {
  const appId = run.env.APP_ID ?? '';
  const gates: GateResult[] = [];
  let section: GateReport['benchmark'];
  let med: BenchmarkMatrixReport | null = null;
  const selected = selectedGates(run.env);
  for (const id of selected) {
    const ev = run.gates[id];
    if (!ev) {
      gates.push(notRun(id, 'no evidence: the gate did not run'));
      continue;
    }
    if (ev.skipped) {
      gates.push(notRun(id, ev.skipped));
      continue;
    }
    switch (id) {
      case 'models':
        gates.push(evalModels(run, ev, appId));
        break;
      case 'benchmark': {
        const b = evalBenchmark(
          run,
          ev,
          appId,
          opts.baseline ?? null,
          opts.baselineName ?? 'baseline',
        );
        gates.push(b.gate);
        section = b.section;
        med = b.median;
        break;
      }
      case 'cycles':
        gates.push(evalCycles(ev, appId));
        break;
      case 'download':
        gates.push(evalDownload(run, ev, appId));
        break;
      case 'corrupt':
        gates.push(evalCorrupt(run, ev, appId));
        break;
      case 'cold-load':
        gates.push(evalColdLoad(ev, appId));
        break;
      case 'lifecycle':
        gates.push(evalLifecycle(ev, appId));
        break;
      case 'offline':
        gates.push(evalOffline(ev, appId));
        break;
    }
  }
  const env = run.env;
  const report: GateReport = {
    version: '1',
    overall:
      gates.length > 0 && gates.every(g => g.status === 'pass')
        ? 'pass'
        : 'fail',
    generated_at: opts.now ?? new Date().toISOString(),
    device: {
      name: run.fixtures.device.name,
      model: dash(env.DEVICE_MODEL),
      soc: run.fixtures.device.soc,
      android: dash(env.ANDROID_RELEASE),
      sdk: dash(env.ANDROID_SDK),
    },
    app_id: dash(appId),
    commit: dash(env.COMMIT),
    llama_rn_version: dash(env.LLAMA_RN_VERSION),
    apk_sha256: dash(env.APK_SHA256),
    started_at: dash(env.STARTED_AT),
    finished_at: dash(env.FINISHED_AT),
    gates,
  };
  if (section) {
    report.benchmark = section;
  }
  return {report, median: med};
}

const MARK: Record<GateStatus, string> = {
  pass: 'PASS',
  fail: 'FAIL',
  not_run: 'NOT RUN',
};

const cellText = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function renderMarkdown(r: GateReport): string {
  const out: string[] = [];
  out.push(`# Device gate report: ${r.device.name}`);
  out.push('');
  out.push(`**Overall: ${r.overall === 'pass' ? 'PASS' : 'FAIL'}**`);
  out.push('');
  out.push('| Field | Value |');
  out.push('|---|---|');
  out.push(`| Device | ${r.device.model ?? 'unknown'} (${r.device.soc}) |`);
  out.push(
    `| Android | ${r.device.android ?? 'unknown'} (SDK ${
      r.device.sdk ?? '?'
    }) |`,
  );
  out.push(`| App | ${r.app_id ?? 'unknown'} |`);
  out.push(`| Commit | ${r.commit ?? 'unknown'} |`);
  out.push(`| llama.rn | ${r.llama_rn_version ?? 'unknown'} |`);
  out.push(`| Started | ${r.started_at ?? 'unknown'} |`);
  out.push(`| Finished | ${r.finished_at ?? 'unknown'} |`);
  out.push('');
  out.push('| Gate | Result | Summary |');
  out.push('|---|---|---|');
  for (const g of r.gates) {
    out.push(`| ${g.title} | ${MARK[g.status]} | ${cellText(g.summary)} |`);
  }
  for (const g of r.gates) {
    if (g.problems.length <= 1 && g.status !== 'fail') {
      continue;
    }
    out.push('');
    out.push(`## ${g.title}: ${MARK[g.status]}`);
    out.push('');
    for (const p of g.problems) {
      out.push(`- ${p}`);
    }
  }
  if (r.benchmark) {
    const b = r.benchmark;
    out.push('');
    out.push(
      `## Benchmark medians (pp${b.bench.pp}/tg${b.bench.tg}, tokens/s)`,
    );
    out.push('');
    out.push('| Model | Backend | pp median | tg median | Runs ok |');
    out.push('|---|---|---|---|---|');
    for (const c of b.cells) {
      out.push(
        `| ${c.model_id} ${c.quant} | ${c.backend} (${
          c.effective_backend
        }) | ${c.pp_median ?? '-'} | ${c.tg_median ?? '-'} | ${c.samples} |`,
      );
    }
    out.push('');
    out.push(
      b.baseline === 'none'
        ? 'No baseline yet: commit `benchmark-median.json` as the device baseline.'
        : `Baseline: ${b.baseline} (${b.baseline_pass ? 'no regression' : 'regressed'})`,
    );
    for (const f of b.flagged) {
      out.push(`- ${f}`);
    }
  }
  out.push('');
  return out.join('\n');
}
