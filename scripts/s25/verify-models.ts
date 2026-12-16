/** Long-answer checks in the isolated Android test app. Never drives the UI. */
import {execFileSync, spawnSync} from 'child_process';
import {randomUUID} from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {
  LONG_ANSWER_PROMPTS,
  PROMPT_IDS,
  passes,
} from '../../src/utils/longAnswerProof.ts';

const pkg = 'com.solarityai.mimir.e2e';
const folder = '/sdcard/Android/data/' + pkg + '/files';
const service = pkg + '/com.pocketpal.testmode.BackgroundProofService';
const classes = ['small', 'medium', 'large'] as const;
type Size = (typeof classes)[number];

export type Candidate = {
  id: string;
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

type Device = {kind: 'phone' | 'emulator'; slug: string; ramBytes: number};
type Status = Record<string, boolean>;
type Measure = {peak: number[]; killed: boolean; exits: number};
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

function positive(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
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
  const {seconds, n_ctx, n_threads, use_mmap, n_gpu_layers, no_extra_bufts} =
    report.load ?? {};
  if (
    !positive(seconds) ||
    n_ctx !== 4096 ||
    n_threads !== 4 ||
    use_mmap !== true ||
    n_gpu_layers !== 0 ||
    no_extra_bufts !== true
  ) {
    throw new Error('Missing or mismatched load settings');
  }
  const load = {
    seconds,
    n_ctx,
    n_threads,
    use_mmap,
    n_gpu_layers,
    no_extra_bufts,
  };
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

function identify(prop: (name: string) => string, mem: string): Device {
  const ramBytes = Number(mem.match(/MemTotal:\s*(\d+)/)?.[1]) * 1024;
  if (!positive(ramBytes)) {
    throw new Error('Missing device memory');
  }
  if (prop('ro.kernel.qemu') === '1' || prop('ro.boot.qemu') === '1') {
    const gb = Math.ceil(ramBytes / 1024 ** 3);
    if (gb === 6 || gb === 8) {
      return {kind: 'emulator', slug: 'emulator-' + gb + 'gb', ramBytes};
    }
  } else if (
    /^SM-S938[A-Z0-9]+$/.test(prop('ro.product.model')) &&
    prop('ro.product.manufacturer').toLowerCase() === 'samsung' &&
    ramBytes >= 10e9
  ) {
    return {kind: 'phone', slug: 'galaxy-s25-ultra-sm8750', ramBytes};
  }
  throw new Error('Unsupported test device or memory cap');
}

function atomic(file: string, data: unknown) {
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(file + '.tmp', file);
}

export class Offline extends Error {}
class FailedAttempt extends Error {}
type Adb = (...args: string[]) => string;
function bridge(serial: string): Adb {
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

export function exitRecords(text: string) {
  const records = [
    ...text.matchAll(/timestamp=(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d+)/g),
  ];
  const empty =
    /^ACTIVITY MANAGER PROCESS EXIT INFO [^\n]+\r?\nLast Timestamp of Persistence Into Persistent Storage: [\d .:-]+$/.test(
      text.trim(),
    );
  if (
    !empty &&
    (!text.includes(pkg) ||
      !records.length ||
      records.length !== (text.match(/ApplicationExitInfo #/g) ?? []).length)
  ) {
    throw new Error('Missing process exit history');
  }
  return new Set(records.map(m => m[1]));
}

function observe(adb: Adb, m: Candidate, runId: string) {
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
    'mimir-long-answer',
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
  const stats: Measure = {peak: [], killed: false, exits: 0};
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
      throw new FailedAttempt('killed');
    }
    const memory = shell('dumpsys', 'meminfo', pkg);
    const rss = Number(memory.match(/TOTAL RSS:\s*(\d+)/)?.[1]);
    if (positive(rss) && completed < 3) {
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
      let report;
      try {
        report = JSON.parse(text);
      } catch {
        // The service rewrites the report after each turn.
      }
      if (report && (report.outcome || report.runs?.length > completed)) {
        stats.exits = Math.max(
          stats.exits,
          [...exits()].filter(stamp => !before.has(stamp)).length,
        );
        stats.killed =
          stats.killed ||
          stats.exits > 0 ||
          shell('pidof', pkg, '||', 'true') !== pid;
        completed = report.runs.length;
        if (report.outcome) {
          if (
            report.cleanup &&
            ['error:load', 'error:answer'].includes(report.outcome)
          ) {
            throw new FailedAttempt('error');
          }
          return collect(m, runId, report, stats);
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

export function verifyModels(
  flags: Record<string, string>,
  out: (s: string) => void,
) {
  const serial = flags.device ?? process.env.ANDROID_SERIAL;
  const tier = flags.class ?? 'all';
  if (!serial || !['all', ...classes].includes(tier)) {
    throw new Error('Use --device <serial> --class small|medium|large|all');
  }
  const adb = bridge(serial);
  const root = path.resolve(flags.out ?? 'e2e/reports/verification');
  const statePath = path.join(root, 'state.json');
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], {
    encoding: 'utf8',
  }).trim();
  const models: Candidate[] = JSON.parse(
    fs.readFileSync('e2e/fixtures/verified-candidates.json', 'utf8'),
  ).models;
  const state = fs.existsSync(statePath)
    ? JSON.parse(fs.readFileSync(statePath, 'utf8'))
    : null;
  if (state && (!flags.resume || state.commit !== commit)) {
    throw new Error(
      'Use --resume with the same revision or choose a fresh output directory',
    );
  }
  const done: Status = state?.done ?? {};
  fs.mkdirSync(root, {recursive: true});
  const reconnect = () => {
    if (/^[\d.]+:\d+$/.test(serial)) {
      spawnSync('adb', ['connect', serial], {timeout: 15000, stdio: 'ignore'});
    }
  };
  const shell = (...args: string[]) => adb('shell', ...args);
  const device = withReconnect(
    () =>
      identify(name => shell('getprop', name), shell('cat', '/proc/meminfo')),
    reconnect,
  );
  if (state && state.device !== device.slug) {
    throw new Error('Resume requires the same device class');
  }
  const pool = models.filter(
    m =>
      (!flags.model || m.id === flags.model) &&
      (tier === 'all' || tier === m.sizeClass) &&
      (device.kind === 'phone' ||
        m.sizeClass === 'small' ||
        (m.sizeClass === 'medium' && device.slug === 'emulator-8gb')),
  );
  if (!pool.some(m => !m.excluded)) {
    throw new Error('No eligible model');
  }
  const save = (next?: string) =>
    atomic(statePath, {commit, device: device.slug, done, next});
  let attempts = 0;
  for (let m = chooseNext(pool, done); m; m = chooseNext(pool, done)) {
    const item = m;
    save(item.id);
    const result = withReconnect(() => {
      const services = shell('dumpsys', 'activity', 'services', pkg);
      if (services.includes('BackgroundProofService')) {
        throw new Offline('Previous run still active');
      }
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
      const version = shell('dumpsys', 'package', pkg).match(
        /versionName=([\d.a-z-]+)/i,
      )?.[1];
      if (!version) {
        throw new Error('Install the Mimir test build first');
      }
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
        proof = observe(adb, item, runId);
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
      const date = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Chicago',
      }).format(new Date());
      return {...proof, device, app: {version, commit, flavor: 'e2e'}, date};
    }, reconnect);
    atomic(path.join(root, item.id + '.json'), result);
    done[item.id] = result.pass;
    save();
    out(item.id + ' ' + (result.pass ? 'pass' : 'fail') + '\n');
    if (++attempts >= Number(flags.limit ?? Infinity)) {
      break;
    }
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
