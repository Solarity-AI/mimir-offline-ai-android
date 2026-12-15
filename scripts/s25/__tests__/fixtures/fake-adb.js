#!/usr/bin/env node
/**
 * Fake `adb` for the run-gates.sh tests. Simulates one phone with the e2e app
 * and its in-app benchmark runner well enough to drive every gate:
 *
 *   FAKE_ADB_MODE      ok (default) | none | two | unauthorized | no-app
 *   FAKE_ADB_STATE     folder for the fake phone's state and the call log
 *   FAKE_ADB_FIXTURES  s25-models.json, for file sizes and pinned hashes
 *   FAKE_ADB_CRASH     text `logcat -b crash -d` prints
 *
 * Runner behaviour: `am start` runs every cell of the pushed bench-config.
 * A cell whose model file is changed on the phone fails to load (the app
 * rejects it). A missing file shows `downloading:` until the next outcome
 * poll, then counts as downloaded.
 */
const fs = require('fs');
const path = require('path');

const mode = process.env.FAKE_ADB_MODE || 'ok';
const stateDir = process.env.FAKE_ADB_STATE;
const stateFile = path.join(stateDir, 'state.json');
const fixtures = JSON.parse(
  fs.readFileSync(process.env.FAKE_ADB_FIXTURES, 'utf8'),
);

let args = process.argv.slice(2);
fs.appendFileSync(path.join(stateDir, 'calls.log'), args.join(' ') + '\n');
if (args[0] === '-s') {
  args = args.slice(2);
}

const state = fs.existsSync(stateFile)
  ? JSON.parse(fs.readFileSync(stateFile, 'utf8'))
  : {alive: false, config: null, report: null, pending: false, files: {}};
if (Object.keys(state.files).length === 0) {
  for (const m of fixtures.models) {
    state.files[m.filename] = 'pristine';
  }
}
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state));
const out = s => process.stdout.write(s);
const byFile = name => fixtures.models.find(m => m.filename === name);
const fileOf = p => path.basename(p);

function runCells() {
  const runs = [];
  let missing = false;
  for (const m of state.config.models) {
    for (const q of m.quants) {
      for (const b of state.config.backends) {
        const f = state.files[q.filename];
        if (!f) {
          missing = true;
        }
        const ok = f === 'pristine' || !f;
        runs.push({
          model_id: m.id,
          quant: q.quant,
          requested_backend: b,
          effective_backend: b === 'gpu' ? 'opencl' : 'cpu',
          pp_avg: ok ? 100 : null,
          tg_avg: ok ? 20 : null,
          wall_ms: 1000,
          init_ms: 400,
          peak_memory_mb: null,
          status: ok ? 'ok' : 'failed',
          error: ok ? undefined : 'Failed to load model',
          timestamp: '2026-01-01T00:00:00Z',
        });
      }
    }
  }
  state.pending = missing;
  state.report = {
    version: '1.1',
    platform: 'android',
    bench: state.config.bench,
    runs,
    outcome: missing ? undefined : 'complete',
  };
}

function shell(cmd) {
  if (process.env.FAKE_ADB_VISIBLE === '1') {
    // A real adb shell consumes stdin, including any inherited fixture list.
    if (/^run-as \S+ find files\/models/.test(cmd)) {
      fs.readFileSync(0);
    }
    const query =
      /^find \/sdcard\/Download\/Mimir\/models\/hf -type f -name (\S+) -exec sha256sum/.exec(
        cmd,
      );
    if (query) {
      const model = byFile(query[1]);
      if (model && state.files[query[1]]) {
        out(
          `${model.sha256}  /sdcard/Download/Mimir/models/hf/${model.hfModelId}/${query[1]}\n`,
        );
      }
      return;
    }
    if (/^run-as \S+ find files\/models/.test(cmd)) {
      out('find: files/models: No such file or directory\n');
      return;
    }
  }
  const runAs = /^run-as \S+ (.*)$/.exec(cmd);
  if (runAs) {
    const c = runAs[1];
    let m;
    if ((m = /^find files\/models .*-name (\S+)$/.exec(c))) {
      const name = m[1];
      const base = name.replace(/\.s25-orig$/, '');
      const model = byFile(base);
      if (model && state.files[name]) {
        out(`files/models/hf/${model.hfModelId}/${name}\n`);
      }
    } else if ((m = /^sha256sum (\S+)$/.exec(c))) {
      const name = fileOf(m[1]);
      const f = state.files[name];
      if (f) {
        const sha =
          f === 'pristine'
            ? byFile(name).sha256
            : f.padEnd(64, '0').slice(0, 64);
        out(`${sha}  ${m[1]}\n`);
      }
    } else if ((m = /^rm -f (\S+)$/.exec(c))) {
      delete state.files[fileOf(m[1])];
    } else if ((m = /^cp (\S+) (\S+)$/.exec(c))) {
      state.files[fileOf(m[2])] = state.files[fileOf(m[1])];
    } else if ((m = /^truncate -s \d+ (\S+)$/.exec(c))) {
      state.files[fileOf(m[1])] = 'aaaa';
    } else if ((m = /^dd .*of=(\S+) .*$/.exec(c))) {
      state.files[fileOf(m[1])] = c.includes('urandom') ? 'bbbb' : 'cccc';
    }
    return;
  }
  if (cmd.startsWith('getprop ')) {
    const props = {
      'ro.product.model': 'SM-S931B',
      'ro.build.version.release': '15',
      'ro.build.version.sdk': '35',
      'ro.soc.model': 'SM8750',
    };
    out((props[cmd.slice(8)] || '') + '\n');
  } else if (cmd.startsWith('pm path ')) {
    if (mode !== 'no-app') {
      out('package:/data/app/base.apk\n');
    }
  } else if (cmd.startsWith('am force-stop')) {
    state.alive = false;
  } else if (cmd.startsWith('rm -f ') && cmd.includes('benchmark-report')) {
    state.report = null;
  } else if (cmd.startsWith('am start')) {
    state.alive = true;
    runCells();
  } else if (cmd.startsWith('ls ') && cmd.includes('benchmark-report')) {
    if (state.report) {
      out('/sdcard/fake/benchmark-report-1.json\n');
    }
  } else if (cmd.startsWith('grep -c')) {
    out(`${state.report ? state.report.runs.length : 0}\n`);
  } else if (cmd.startsWith('grep ')) {
    if (state.pending) {
      // The download finishes between two polls.
      for (const name of Object.keys(byFileMap())) {
        if (!state.files[name]) {
          state.files[name] = 'pristine';
        }
      }
      runCells();
    } else if (state.report && state.report.outcome) {
      out(`  "outcome": "${state.report.outcome}",\n`);
    }
  } else if (cmd.startsWith('pidof ')) {
    if (state.alive) {
      out('4242\n');
    }
  } else if (cmd.startsWith('uiautomator dump')) {
    const status = state.pending ? 'downloading:model.gguf' : 'complete';
    out(
      `<node resource-id="bench-runner-screen-status" content-desc="${status}" />`,
    );
  }
}

function byFileMap() {
  const map = {};
  for (const m of state.config ? state.config.models : []) {
    for (const q of m.quants) {
      map[q.filename] = true;
    }
  }
  return map;
}

const [cmd, ...rest] = args;
let code = 0;
switch (cmd) {
  case 'devices':
    out('List of devices attached\n');
    if (mode === 'ok' || mode === 'no-app') {
      out('10.0.0.2:40000\tdevice\n');
    } else if (mode === 'two') {
      out('10.0.0.2:40000\tdevice\nemulator-5554\tdevice\n');
    } else if (mode === 'unauthorized') {
      out('10.0.0.2:40000\tunauthorized\n');
    }
    break;
  case 'connect':
    out(`connected to ${rest[0]}\n`);
    break;
  case 'get-state':
    if (mode === 'ok' || mode === 'no-app' || mode === 'two') {
      out('device\n');
    } else if (mode === 'unauthorized') {
      process.stderr.write('error: device unauthorized.\n');
      code = 1;
    } else {
      process.stderr.write("error: device '10.0.0.2:40000' not found\n");
      code = 1;
    }
    break;
  case 'install':
    out('Success\n');
    break;
  case 'push':
    if (rest[1].endsWith('bench-config.json')) {
      state.config = JSON.parse(fs.readFileSync(rest[0], 'utf8'));
    }
    break;
  case 'pull':
    if (state.report) {
      fs.writeFileSync(rest[1], JSON.stringify(state.report, null, 2));
    } else {
      code = 1;
    }
    break;
  case 'logcat':
    if (rest.includes('-d')) {
      out(process.env.FAKE_ADB_CRASH || '');
    }
    break;
  case 'shell':
    shell(rest.join(' '));
    break;
  default:
    process.stderr.write(`fake adb: unsupported ${cmd}\n`);
    code = 1;
}
save();
process.exit(code);
