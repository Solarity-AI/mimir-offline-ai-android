/**
 * run-gates.sh against a fake adb (fixtures/fake-adb.js): argument errors,
 * every no-device path, the dry run, and one full run of every gate whose
 * evidence the real report builder must accept.
 */
import {spawnSync} from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const {bashPathList, resolveBash} = require('../../lib/bash');

const BASH = resolveBash();

const REPO = path.resolve(__dirname, '../../..');
const SCRIPT = path.join(REPO, 'scripts/s25/run-gates.sh');
const FIXTURES_FILE = path.join(REPO, 'e2e/fixtures/s25-models.json');
const APP = 'com.example.app.e2e';
// Stops a script that hangs. The full run starts Bash and node some hundred
// times, which is slow on Windows: 419 s there, beside other work.
const HANG_LIMIT_MS = process.platform === 'win32' ? 900_000 : 300_000;

const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) {
    fs.rmSync(d, {recursive: true, force: true});
  }
});

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's25-run-'));
  tmpDirs.push(dir);
  const bin = path.join(dir, 'bin');
  const state = path.join(dir, 'state');
  fs.mkdirSync(bin);
  fs.mkdirSync(state);
  const adb = path.join(bin, 'adb');
  fs.copyFileSync(path.join(__dirname, 'fixtures/fake-adb.js'), adb);
  fs.chmodSync(adb, 0o755);
  return {dir, state};
}

function run(
  args: string[],
  opts: {mode?: string; env?: Record<string, string>; adb?: boolean} = {},
) {
  const {dir, state} = setup();
  const env: Record<string, string> = {
    PATH: bashPathList([
      opts.adb === false ? '' : path.join(dir, 'bin'),
      path.dirname(process.execPath),
      '/usr/bin:/bin:/usr/sbin:/sbin',
    ]),
    HOME: dir,
    FAKE_ADB_MODE: opts.mode ?? 'ok',
    FAKE_ADB_STATE: state,
    FAKE_ADB_FIXTURES: FIXTURES_FILE,
    S25_APP_ID: APP,
    S25_POLL_S: '0',
    S25_BENCH_COOLDOWN_S: '0',
    S25_LIFECYCLE_PAUSE_S: '0',
    S25_DL_INTERRUPT_MIN_S: '0',
    S25_DL_INTERRUPT_MAX_S: '0',
    S25_RUN_TIMEOUT_S: '5',
    S25_DOWNLOAD_TIMEOUT_S: '5',
    S25_DL_START_TIMEOUT_S: '5',
    ...opts.env,
  };
  const res = spawnSync(BASH, [SCRIPT, ...args], {
    cwd: REPO,
    env,
    encoding: 'utf8',
    timeout: HANG_LIMIT_MS,
  });
  const callsFile = path.join(state, 'calls.log');
  return {
    code: res.status,
    out: `${res.stdout}${res.stderr}`,
    calls: fs.existsSync(callsFile) ? fs.readFileSync(callsFile, 'utf8') : '',
    dir,
  };
}

describe('run-gates.sh arguments', () => {
  it('prints usage with --help', () => {
    const r = run(['--help']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('Usage:');
    expect(r.calls).toBe('');
  });

  it('exits 2 on an unknown option, a missing value or an unknown gate', () => {
    expect(run(['--fast']).code).toBe(2);
    const missing = run(['--gates']);
    expect(missing.code).toBe(2);
    expect(missing.out).toMatch(/--gates needs a value/);
    const gate = run(['--gates', 'cycles,warp']);
    expect(gate.code).toBe(2);
    expect(gate.out).toMatch(/unknown gate "warp"/);
    expect(gate.calls).toBe('');
  });

  it('exits 2 when the APK file does not exist', () => {
    const r = run(['--apk', '/nonexistent/app.apk']);
    expect(r.code).toBe(2);
    expect(r.out).toMatch(/APK not found/);
  });
});

describe('run-gates.sh device checks', () => {
  it('fails clearly when adb is missing', () => {
    const r = run([], {adb: false, env: {ADB: 'adb-not-installed'}});
    expect(r.code).toBe(3);
    expect(r.out).toMatch(/adb not found/);
  });

  it('fails clearly when no device is connected', () => {
    const r = run([], {mode: 'none'});
    expect(r.code).toBe(3);
    expect(r.out).toMatch(/no Android device connected/);
    expect(r.out).toMatch(/adb connect/);
    expect(r.calls).not.toMatch(/install|push|am start/);
  });

  it('asks for ANDROID_SERIAL when adb sees two devices', () => {
    const r = run([], {mode: 'two'});
    expect(r.code).toBe(3);
    expect(r.out).toMatch(/set ANDROID_SERIAL/);
  });

  it('names an unauthorized phone', () => {
    const r = run([], {
      mode: 'unauthorized',
      env: {ANDROID_SERIAL: '10.0.0.2:40000'},
    });
    expect(r.code).toBe(3);
    expect(r.out).toMatch(/accept the debugging prompt/);
  });

  it('fails when ANDROID_SERIAL names a device adb cannot reach', () => {
    const r = run([], {mode: 'none', env: {ANDROID_SERIAL: '10.0.0.9:5555'}});
    expect(r.code).toBe(3);
    expect(r.out).toMatch(/no usable device/);
  });

  it('runs adb connect for --connect and uses that device', () => {
    const r = run(['--connect', '10.0.0.2:40000', '--dry-run'], {mode: 'ok'});
    expect(r.code).toBe(0);
    expect(r.calls).toMatch(/^connect 10\.0\.0\.2:40000$/m);
    expect(r.calls).toMatch(/^-s 10\.0\.0\.2:40000 get-state$/m);
  });

  it('fails when the app is not installed', () => {
    const r = run(['--gates', 'cycles'], {mode: 'no-app'});
    expect(r.code).toBe(3);
    expect(r.out).toMatch(/is not installed/);
  });

  it('prints the plan on --dry-run and changes nothing', () => {
    const r = run(['--dry-run', '--gates', 'mvp'], {mode: 'ok'});
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/Device: SM-S931B/);
    expect(r.out).toMatch(
      /Gates: download models cycles cold-load corrupt lifecycle/,
    );
    expect(r.out).not.toMatch(/10\.0\.0\.2/);
    expect(r.calls).not.toMatch(/install|push|am start|force-stop/);
  });
});

describe('run-gates.sh full run', () => {
  it('drives every gate and writes a passing report', () => {
    const out = path.join(os.tmpdir(), `s25-out-${process.pid}-${Date.now()}`);
    tmpDirs.push(out);
    const r = run([
      '--gates',
      'all',
      '--out',
      out,
      '--baseline',
      '/nonexistent.json',
    ]);
    expect(r.out).toContain('Overall: PASS');
    expect(r.code).toBe(0);
    const report = JSON.parse(
      fs.readFileSync(path.join(out, 'report.json'), 'utf8'),
    );
    expect(
      report.gates.map(
        (g: {id: string; status: string}) => `${g.id}:${g.status}`,
      ),
    ).toEqual([
      'download:pass',
      'models:pass',
      'benchmark:pass',
      'cycles:pass',
      'cold-load:pass',
      'corrupt:pass',
      'lifecycle:pass',
    ]);
    expect(report.app_id).toBe(APP);
    expect(fs.existsSync(path.join(out, 'benchmark-median.json'))).toBe(true);
    // Every launch is a cold start through the runner deep link.
    expect(r.calls).toMatch(/pocketpal:\/\/e2e\/benchmark\?autostart=1/);
    expect(r.calls).toMatch(
      new RegExp(`am force-stop ${APP.replace(/\./g, '\\.')}`),
    );
    // The phone's address never lands in the evidence.
    const env = fs.readFileSync(path.join(out, 'run.env'), 'utf8');
    expect(env).not.toMatch(/10\.0\.0\.2/);
  }, 900_000);

  it('hashes visible downloads without handing shared paths to mutation gates', () => {
    const out = path.join(
      os.tmpdir(),
      `s25-shared-${process.pid}-${Date.now()}`,
    );
    tmpDirs.push(out);
    const result = run(['--gates', 'models', '--out', out], {
      env: {FAKE_ADB_VISIBLE: '1'},
    });
    expect(result.out).toContain('Overall: PASS');
    expect(result.code).toBe(0);
    expect(result.calls).toContain('find /sdcard/Download/Mimir/models/hf');
    expect(result.calls).not.toMatch(
      /(?:rm |truncate |cp |dd ).*Download\/Mimir/,
    );
  }, 120_000);

  it('fails the run when the app crashed natively during the cycles', () => {
    const out = path.join(
      os.tmpdir(),
      `s25-crash-${process.pid}-${Date.now()}`,
    );
    tmpDirs.push(out);
    const r = run(['--gates', 'cycles', '--out', out], {
      env: {
        FAKE_ADB_CRASH: `F DEBUG : pid: 4242, tid: 1, name: x  >>> ${APP} <<<\n`,
      },
    });
    expect(r.code).toBe(1);
    const report = JSON.parse(
      fs.readFileSync(path.join(out, 'report.json'), 'utf8'),
    );
    const cycles = report.gates.find((g: {id: string}) => g.id === 'cycles');
    expect(cycles.status).toBe('fail');
    expect(cycles.problems.join(' ')).toMatch(/native crash/);
  }, 120_000);
});
