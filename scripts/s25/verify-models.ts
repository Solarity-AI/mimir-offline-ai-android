/** Long-answer checks in the isolated Android test app. Never drives the UI. */
import {execFileSync, spawnSync} from 'child_process';
import {randomUUID} from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {performance} from 'perf_hooks';
import {
  LONG_ANSWER_PROMPTS,
  PROMPT_IDS,
  passes,
} from '../../src/utils/longAnswerProof.ts';
import {identify, runsCard} from './devices.ts';

const pkg = 'com.solarityai.mimir.e2e';
export const folder = '/sdcard/Android/data/' + pkg + '/files';
const service = pkg + '/com.pocketpal.testmode.BackgroundProofService';
export const classes = ['small', 'medium', 'large'] as const;
type Size = (typeof classes)[number];

export type Candidate = {
  id: string;
  category: string;
  hfModelId: string;
  filename: string;
  size: number;
  sha256: string;
  quant: string;
  sizeClass: Size;
  rank: number;
  excluded: boolean;
  star: boolean;
};

type Status = Record<string, boolean>;
export type Measure = {
  peak: number[];
  killed: boolean;
  exits: number;
  /** Why each new exit happened, by Android's own reason code. */
  reasons?: string[];
};
const pause = (ms: number) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function chooseNext(pool: Candidate[], done: Status) {
  for (const tier of classes) {
    const ranked = pool
      .filter(m => m.sizeClass === tier && !m.excluded)
      .sort((a, b) => a.rank - b.rank);
    const pending = ranked.filter(m => !(m.id in done));
    const passed = ranked.filter(m => done[m.id]).length;
    if (passed >= 10 || !pending.length) {
      continue;
    }
    // Immediately replace a failed pick, then return to the ranked list.
    if (passed + pending.filter(m => m.star).length < 10) {
      return pending.find(m => !m.star) ?? pending[0];
    }
    return pending[0];
  }
}

export function configFor(m: Candidate, runId: string, preseeded = false) {
  const {id, hfModelId, filename, quant, size, sha256} = m;
  return {
    mode: 'long_answer',
    runId,
    preseeded,
    models: [{id, hfModelId, quants: [{filename, quant, size, sha256}]}],
    prompts: LONG_ANSWER_PROMPTS,
    backends: ['cpu'],
    maxTokens: 3200,
    stopAtChars: 6000,
  };
}

export function positive(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

/** The load settings of a run on the phone processor. Refuses any other. */
export function loadOf(load: any) {
  const {seconds, n_ctx, n_threads, use_mmap, n_gpu_layers, no_extra_bufts} =
    load ?? {};
  if (
    !positive(seconds) ||
    !Number.isSafeInteger(n_ctx) ||
    n_ctx < 4096 ||
    n_threads !== 4 ||
    use_mmap !== true ||
    n_gpu_layers !== 0 ||
    no_extra_bufts !== true
  ) {
    throw new Error('Missing or mismatched load settings');
  }
  return {seconds, n_ctx, n_threads, use_mmap, n_gpu_layers, no_extra_bufts};
}

// Treat everything from the device as untrusted. Do not copy unknown fields,
// errors, paths, device identifiers, prompts or answers into a public result.
export function collect(
  m: Candidate,
  runId: string,
  report: any,
  stats: Measure,
) {
  const {id, hfModelId, filename, size, sha256} = m;
  const pin = {id, hfModelId, filename, size, sha256};
  if (
    report?.runId !== runId ||
    report.cleanup !== true ||
    Object.entries(pin).some(([key, value]) => report[key] !== value)
  ) {
    throw new Error('Missing identity or cleanup proof');
  }
  const load = loadOf(report.load);
  if (load.n_ctx !== 4096) {
    throw new Error('Missing or mismatched load settings');
  }
  if (!Array.isArray(report.runs) || report.runs.length > 3) {
    throw new Error('Unexpected answer count');
  }
  const runs = report.runs.map((row, i) => {
    const {
      prompt,
      chars,
      tokenLimit,
      unique5,
      tokensPerSecond,
      seconds: elapsed,
      promptTokens,
      thinkingTokens,
      stop,
    } = row;
    if (
      prompt !== PROMPT_IDS[i] ||
      !Number.isSafeInteger(chars) ||
      chars < 0 ||
      (tokenLimit !== undefined && ![2400, 3200].includes(tokenLimit)) ||
      !Number.isFinite(unique5) ||
      unique5 < 0 ||
      unique5 > 1 ||
      !positive(elapsed) ||
      !positive(tokensPerSecond) ||
      !positive(stats.peak[i]) ||
      !Number.isSafeInteger(promptTokens) ||
      promptTokens <= 0 ||
      !Number.isSafeInteger(thinkingTokens) ||
      thinkingTokens < 0 ||
      !['limit', 'model_end', 'killed', 'stalled', 'error'].includes(stop)
    ) {
      throw new Error('Invalid or missing run measurements');
    }
    return {
      prompt,
      chars,
      tokenLimit,
      unique5,
      tokensPerSecond,
      seconds: elapsed,
      promptTokens,
      thinkingTokens,
      stop,
      peakRssMb: stats.peak[i],
      killed: stats.killed,
    };
  });
  const pass =
    report.outcome === 'complete' &&
    stats.exits === 0 &&
    runs.length === 3 &&
    runs.every(passes);
  return {...pin, load, runs, newExits: stats.exits, pass};
}

export function ready(battery: string, disk: string, bytes: number) {
  const temp = Number(battery.match(/temperature:\s*(\d+)/)?.[1]);
  const level = Number(battery.match(/level:\s*(\d+)/)?.[1]);
  const free =
    Number(disk.trim().split('\n').pop()?.trim().split(/\s+/)[3]) * 1024;
  return (
    (level >= 30 || /powered: true/.test(battery)) &&
    temp < 420 &&
    free >= bytes + Math.ceil(bytes / 20) + 500 * 1024 ** 2
  );
}

export function atomic(file: string, data: unknown) {
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(file + '.tmp', file);
}

export class Offline extends Error {}
class FailedAttempt extends Error {}
export type Adb = (...args: string[]) => string;
export function bridge(serial: string): Adb {
  return (...args) => {
    const result = spawnSync('adb', ['-s', serial, ...args], {
      encoding: 'utf8',
      timeout: args[0] === 'push' ? 3600000 : 30000,
    });
    if (result.status !== 0) {
      if (
        /offline|device .*not found|closed|no devices/i.test(
          result.stderr ?? '',
        )
      ) {
        throw new Offline('Device unavailable');
      }
      throw new Error('Device command failed: ' + args[0]);
    }
    return result.stdout.trim();
  };
}

// The numbers of Android's ApplicationExitInfo. Only these names are kept:
// the text next to them can hold anything.
const EXIT_REASONS = [
  'unknown',
  'exit-self',
  'signaled',
  'low-memory',
  'crash',
  'crash-native',
  'anr',
  'initialization-failure',
  'permission-change',
  'excessive-resource-usage',
  'user-requested',
  'user-stopped',
  'dependency-died',
  'other',
  'freezer',
  'package-state-change',
  'package-updated',
];

/** Every recorded process exit: its time and the reason. */
export function exitRecords(text: string) {
  const records = text
    .split('ApplicationExitInfo #')
    .slice(1)
    .map(
      row =>
        [
          row.match(/timestamp=(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+)/)?.[1] ??
            '',
          EXIT_REASONS[Number(row.match(/\breason=(\d+)/)?.[1])] ?? 'unknown',
        ] as const,
    );
  const empty =
    /^ACTIVITY MANAGER PROCESS EXIT INFO [^\n]+\r?\nLast Timestamp of Persistence Into Persistent Storage: [\d .:-]+$/.test(
      text.trim(),
    );
  if (
    !empty &&
    (!text.includes(pkg) ||
      !records.length ||
      records.some(([stamp]) => !stamp))
  ) {
    throw new Error('Missing process exit history');
  }
  return new Map(records);
}

/**
 * Starts 1 named run of the test service and follows its report, whose
 * finished turns are the list `rows`. A report without an outcome means that
 * the process was lost.
 */
export function observe(
  adb: Adb,
  runId: string,
  name: string,
  rows: 'runs' | 'replies',
) {
  const shell = (...args: string[]) => adb('shell', ...args);
  const exits = () =>
    exitRecords(shell('dumpsys', 'activity', 'exit-info', pkg));
  const before = exits();
  const result = folder + '/benchmark-report-' + runId + '.json';
  const started = shell(
    'am',
    'start-foreground-service',
    '-n',
    service,
    '--es',
    'model',
    name,
    '--es',
    'prompt',
    runId,
  );
  if (
    !started.includes('Starting service:') ||
    /Error|Exception|denied/i.test(started)
  ) {
    throw new Error('Test service did not start');
  }
  const stats: Measure = {peak: [], killed: false, exits: 0, reasons: []};
  const seen = new Map<string, string>();
  const track = () => {
    for (const [stamp, reason] of exits()) {
      if (!before.has(stamp)) {
        seen.set(stamp, reason);
      }
    }
    stats.exits = seen.size;
    stats.reasons = [...seen.values()];
  };
  let report: any = {};
  const launched = Date.now();
  const end = launched + 4 * 3600000;
  let pid = '';
  let completed = 0;
  while (Date.now() < end) {
    const start = Date.now();
    const current = shell('pidof', pkg, '||', 'true');
    if (!pid && /^\d+$/.test(current)) {
      pid = current;
    }
    if (!pid && Date.now() - launched < 15000) {
      pause(500);
      continue;
    }
    if (!pid || pid !== current) {
      stats.killed = true;
      // Android can write the reason a moment after the process is gone.
      for (let i = 0; i < 4 && !stats.exits; i++) {
        pause(2500);
        track();
      }
      return {report, stats};
    }
    const memory = shell('dumpsys', 'meminfo', pkg);
    const rss = Number(memory.match(/TOTAL RSS:\s*(\d+)/)?.[1]);
    if (positive(rss)) {
      stats.peak[completed] = Math.max(stats.peak[completed] ?? 0, rss / 1024);
    }
    const text = shell(
      'if',
      '[',
      '-f',
      result,
      '];',
      'then',
      'cat',
      result,
      ';',
      'fi',
    );
    if (text) {
      try {
        report = JSON.parse(text) ?? {};
      } catch {
        // The service rewrites the report after each turn.
      }
      const finished = report[rows]?.length ?? 0;
      if (report.outcome || finished > completed) {
        track();
        stats.killed =
          stats.killed ||
          stats.exits > 0 ||
          shell('pidof', pkg, '||', 'true') !== pid;
        // Short turns can end between 2 polls. They share the same sample.
        for (let i = completed; i < finished && positive(rss); i++) {
          stats.peak[i] ??= rss / 1024;
        }
        completed = finished;
        if (report.outcome) {
          return {report, stats};
        }
      }
    }
    pause(Math.max(0, 2500 - (Date.now() - start)));
  }
  throw new Error('Test deadline exceeded');
}

export function withReconnect<T>(
  run: () => T,
  reconnect: () => void,
  wait = pause,
): T {
  for (let i = 0; ; i++) {
    try {
      return run();
    } catch (e) {
      if (!(e instanceof Offline) || i >= 30) {
        throw e;
      }
      wait(60000);
      reconnect();
    }
  }
}

/** Finds the device and refuses every device outside the list. */
export function connect(serial: string) {
  const adb = bridge(serial);
  const shell = (...args: string[]) => adb('shell', ...args);
  const reconnect = () => {
    if (/^[\d.]+:\d+$/.test(serial)) {
      spawnSync('adb', ['connect', serial], {timeout: 15000, stdio: 'ignore'});
    }
  };
  const device = withReconnect(
    () =>
      identify(name => shell('getprop', name), shell('cat', '/proc/meminfo')),
    reconnect,
  );
  return {adb, shell, reconnect, device};
}

/** The commit and the engine version of this checkout. */
export function checkout() {
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], {
    encoding: 'utf8',
  }).trim();
  const engine: string = JSON.parse(fs.readFileSync('package.json', 'utf8'))
    .dependencies['llama.rn'];
  return {commit, engine};
}

export function requireIdle(adb: Adb) {
  const services = adb('shell', 'dumpsys', 'activity', 'services', pkg);
  if (services.includes('BackgroundProofService')) {
    throw new Offline('Previous run still active');
  }
}

export function appVersion(adb: Adb) {
  const version = adb('shell', 'dumpsys', 'package', pkg).match(
    /versionName=([\d.a-z-]+)/i,
  )?.[1];
  if (!version) {
    throw new Error('Install the Mimir test build first');
  }
  return version;
}

export const today = () =>
  new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Chicago'}).format(
    new Date(),
  );

const holdsJson = (dir: string) =>
  fs.existsSync(dir) &&
  fs.readdirSync(dir).some(name => name.endsWith('.json'));

export function verifyModels(
  flags: Record<string, string>,
  out: (s: string) => void,
) {
  const serial = flags.device ?? process.env.ANDROID_SERIAL;
  const tier = flags.class ?? 'all';
  if (!serial || !['all', ...classes].includes(tier)) {
    throw new Error('Use --device <serial> --class small|medium|large|all');
  }
  const results = path.resolve(flags.out ?? 'e2e/reports/verification');
  // Before the folders per device, the files of a run lay directly in here.
  if (holdsJson(results)) {
    throw new Error(
      'The output directory has result files directly in it, the old layout. Choose a fresh output directory',
    );
  }
  const {commit, engine} = checkout();
  const models: Candidate[] = JSON.parse(
    fs.readFileSync('e2e/fixtures/verified-candidates.json', 'utf8'),
  ).models.filter((m: Candidate) => m.category === 'uncensored');
  const {adb, shell, reconnect, device} = connect(serial);
  // 1 folder per device, so 2 devices can run and resume at the same time.
  const root = path.join(results, device.slug);
  const statePath = path.join(root, 'state.json');
  const state = fs.existsSync(statePath)
    ? JSON.parse(fs.readFileSync(statePath, 'utf8'))
    : null;
  if (state ? !flags.resume || state.commit !== commit : holdsJson(root)) {
    throw new Error(
      'Use --resume with the same revision or choose a fresh output directory',
    );
  }
  const done: Status = state?.done ?? {};
  if (state && state.device !== device.slug) {
    throw new Error('Resume requires the same device class');
  }
  const pool = models.filter(
    m =>
      (!flags.model || m.id === flags.model) &&
      (tier === 'all' || tier === m.sizeClass) &&
      runsCard(device.ramBytes, m.sizeClass),
  );
  if (!pool.some(m => !m.excluded)) {
    throw new Error('No eligible model');
  }
  fs.mkdirSync(root, {recursive: true});
  const save = (next?: string) =>
    atomic(statePath, {commit, device: device.slug, done, next});
  const attempt = (item: Candidate) =>
    withReconnect(() => {
      requireIdle(adb);
      if (
        !ready(
          shell('dumpsys', 'battery'),
          shell('df', '-k', '/data'),
          item.size,
        )
      ) {
        throw new Error(
          'Battery, temperature or free storage outside test limits',
        );
      }
      const version = appVersion(adb);
      const runId = randomUUID();
      const cfg = path.join(root, 'bench-config.json');
      atomic(cfg, configFor(item, runId, !!flags.cache));
      shell('mkdir', '-p', folder);
      if (flags.cache) {
        adb(
          'push',
          path.join(flags.cache, item.sha256 + '.gguf'),
          folder + '/bench-source-' + runId + '.gguf',
        );
      }
      adb('push', cfg, folder + '/bench-config.json');
      let proof;
      try {
        const {report, stats} = observe(
          adb,
          runId,
          'mimir-long-answer',
          'runs',
        );
        if (!report.outcome) {
          throw new FailedAttempt('killed');
        }
        if (
          report.cleanup &&
          ['error:load', 'error:answer'].includes(report.outcome)
        ) {
          throw new FailedAttempt(report.outcome);
        }
        proof = collect(item, runId, report, stats);
      } catch (e) {
        if (!(e instanceof FailedAttempt)) {
          throw e;
        }
        proof = {
          id: item.id,
          sha256: item.sha256,
          pass: false,
          stop: e.message,
        };
      }
      const app = {version, commit, flavor: 'e2e'};
      return {...proof, device, app, engine, date: today()};
    }, reconnect);

  // 1 row per run, so a resumed run keeps the numbers of the ones before it.
  const summaryPath = path.join(root, 'summary.json');
  const earlier = fs.existsSync(summaryPath)
    ? JSON.parse(fs.readFileSync(summaryPath, 'utf8')).runs
    : [];
  const run = {date: today(), seconds: 0, attempted: 0, passed: 0, failed: 0};
  // Not the time of day: the computer can correct its clock during the run.
  const start = performance.now();
  const sumUp = () => {
    run.seconds = Math.round((performance.now() - start) / 1000);
    atomic(summaryPath, {device: device.slug, commit, runs: [...earlier, run]});
  };
  try {
    for (let m = chooseNext(pool, done); m; m = chooseNext(pool, done)) {
      save(m.id);
      run.attempted++;
      const result = attempt(m);
      atomic(path.join(root, m.id + '.json'), result);
      done[m.id] = result.pass;
      run[result.pass ? 'passed' : 'failed']++;
      save();
      sumUp();
      out(m.id + ' ' + (result.pass ? 'pass' : 'fail') + '\n');
      if (run.attempted >= Number(flags.limit ?? Infinity)) {
        break;
      }
    }
  } finally {
    // Also after an error. A model it cut off counts as attempted only.
    sumUp();
    const {seconds, attempted, passed, failed} = run;
    out(
      `${device.slug}: ${attempted} attempted, ${passed} passed, ${failed} failed in ${seconds} s\n`,
    );
  }
  return classes.every(c => {
    const selected = pool.filter(m => m.sizeClass === c && !m.excluded);
    return (
      selected.filter(m => done[m.id]).length >= Math.min(10, selected.length)
    );
  })
    ? 0
    : 1;
}
