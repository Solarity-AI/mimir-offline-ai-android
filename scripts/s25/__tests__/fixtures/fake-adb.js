#!/usr/bin/env node
/**
 * Fake `adb` for the run-gates.sh and verify-models tests. Simulates one phone
 * with the e2e app, its in-app benchmark runner and its long-answer service
 * well enough to drive every gate and a full verify-models run:
 *
 *   FAKE_ADB_MODE      ok (default) | none | two | unauthorized | no-app
 *   FAKE_ADB_STATE     folder for the fake phone's state and the call log
 *   FAKE_ADB_FIXTURES  s25-models.json, for file sizes and pinned hashes
 *   FAKE_ADB_CRASH     text `logcat -b crash -d` prints
 *   FAKE_ADB_MODEL     model code the device reports (default SM-S931B)
 *   FAKE_ADB_MAKER     manufacturer the device reports (default samsung)
 *   FAKE_ADB_MEM_KB    memory the device reports, in kB (default 11379720)
 *   FAKE_ADB_AIRPLANE  1 when airplane mode is on (default 0)
 *   FAKE_ADB_NET       JSON by table (tcp, tcp6, udp, udp6): its rows
 *   FAKE_ADB_CATALOG   JSON by model id, how its catalog check goes: {text, image,
 *                      audio, video: fields of that reply, exit: the reason code
 *                      of a lost process, drop: true to lose the connection,
 *                      outcome, report: 1 the app's own code wrote}. The
 *                      long-answer service takes drop, exit and outcome
 *
 * Runner behaviour: `am start` runs every cell of the pushed bench-config.
 * A cell whose model file is changed on the phone fails to load (the app
 * rejects it). A missing file shows `downloading:` until the next outcome
 * poll, then counts as downloaded.
 *
 * Long-answer service: `am start-foreground-service` starts it, and every read
 * of its report shows 1 more finished answer, up to 3. In a catalog check the
 * 1st read shows every reply: 1 for the text, 1 per media file pushed before.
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
const plan = JSON.parse(process.env.FAKE_ADB_CATALOG || '{}');
const act = plan[state.config?.models?.[0]?.id] || {};
if (act.drop && state.started) {
  process.stderr.write('error: device offline\n');
  process.exit(1);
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

function longAnswerReport() {
  const [{id, hfModelId, quants}] = state.config.models;
  const {filename, size, sha256} = quants[0];
  if (act.outcome || act.exit) {
    // The load failed: no load settings and no answer. The app names the
    // outcome, or its process is lost and Android notes why.
    if (act.exit) {
      state.alive = false;
      state.exits = [...(state.exits || []), act.exit];
    }
    const {runId} = state.config;
    const pins = {id, hfModelId, filename, size, sha256};
    const {outcome} = act;
    return {runId, ...pins, runs: [], cleanup: !act.exit, outcome};
  }
  state.answers = Math.min(3, state.answers + 1);
  const done = state.answers === 3;
  return {
    runId: state.config.runId,
    ...{id, hfModelId, filename, size, sha256},
    load: {
      seconds: 1,
      n_ctx: 4096,
      n_threads: 4,
      n_gpu_layers: 0,
      use_mmap: true,
      no_extra_bufts: true,
    },
    runs: ['tides', 'bread', 'bicycle'].slice(0, state.answers).map(prompt => ({
      prompt,
      chars: 5000,
      unique5: 0.6,
      tokensPerSecond: 4,
      seconds: 350,
      promptTokens: 55,
      thinkingTokens: 0,
      stop: 'model_end',
    })),
    cleanup: done,
    outcome: done ? 'complete' : undefined,
  };
}

function catalogReport() {
  const [{id, hfModelId, quants}] = state.config.models;
  const {filename, size, sha256} = quants[0];
  const {runId} = state.config;
  const reply = {
    chars: 900,
    tokensPerSecond: 5,
    seconds: 40,
    promptTokens: 30,
    thinkingTokens: 0,
    stop: 'model_end',
    answer: 'private',
  };
  const kinds = (state.media || [])
    .filter(name => name.startsWith(`bench-source-${runId}-`))
    .map(name => name.slice(`bench-source-${runId}-`.length).split('.')[0]);
  const load = {
    seconds: 1,
    n_ctx: 4096,
    n_threads: 4,
    n_gpu_layers: 0,
    use_mmap: true,
    no_extra_bufts: true,
  };
  const replies = [
    {kind: 'text', ...reply, ...act.text},
    ...kinds.map(kind => ({kind, ...reply, chars: 5, hit: true, ...act[kind]})),
  ];
  const report = {runId, id, hfModelId, filename, size, sha256};
  if (act.report) {
    return {...act.report, runId};
  }
  if (act.exit) {
    // The process is lost during the 2nd reply. Android notes why.
    state.alive = false;
    state.exits = [...(state.exits || []), act.exit];
    return {...report, load, replies: replies.slice(0, 1), cleanup: false};
  }
  const outcome = act.outcome || 'complete';
  return outcome === 'complete'
    ? {...report, load, replies, cleanup: true, outcome, note: 'private'}
    : {...report, replies: [], cleanup: true, outcome};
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
      'ro.product.model': process.env.FAKE_ADB_MODEL || 'SM-S931B',
      'ro.product.manufacturer': process.env.FAKE_ADB_MAKER || 'samsung',
      'ro.build.version.release': '15',
      'ro.build.version.sdk': '35',
      'ro.soc.model': 'SM8750',
    };
    out((props[cmd.slice(8)] || '') + '\n');
  } else if (cmd === 'cat /proc/meminfo') {
    out(`MemTotal:       ${process.env.FAKE_ADB_MEM_KB || 11379720} kB\n`);
  } else if (cmd === 'dumpsys battery') {
    out('  AC powered: true\n  level: 80\n  temperature: 300\n');
  } else if (cmd === 'df -k /data') {
    out('Filesystem 1K-blocks Used Available\n/dev/fake 2 1 100000000\n');
  } else if (cmd.startsWith('dumpsys package ')) {
    out('    versionName=1.0.0\n');
  } else if (cmd.startsWith('dumpsys activity exit-info ')) {
    out('ACTIVITY MANAGER PROCESS EXIT INFO (dumpsys activity exit-info)\n');
    out('Last Timestamp of Persistence Into Persistent Storage: 1970-01-01\n');
    (state.exits || []).forEach((reason, i) =>
      out(
        `  package: ${cmd.split(' ').pop()}\n    ApplicationExitInfo #${i}:\n` +
          `      timestamp=2026-01-01 00:00:0${i}.000 pid=4242\n` +
          `      reason=${reason} (PRIVATE) subreason=0 (UNKNOWN)\n`,
      ),
    );
  } else if (cmd.startsWith('dumpsys meminfo ')) {
    out('           TOTAL RSS:   358400\n');
  } else if (cmd.startsWith('am start-foreground-service ')) {
    state.alive = true;
    state.started = true;
    state.answers = 0;
    out('Starting service: Intent { }\n');
  } else if (cmd.startsWith('if [ -f ')) {
    const check = state.config.mode === 'catalog_check';
    out(JSON.stringify(check ? catalogReport() : longAnswerReport()));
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
  } else if (cmd.startsWith('monkey -p ')) {
    state.alive = true;
  } else if (cmd === 'settings get global airplane_mode_on') {
    out(`${process.env.FAKE_ADB_AIRPLANE || 0}\n`);
  } else if (cmd.startsWith('pm list packages -U ')) {
    // Android matches a part of the name, so a 2nd package shows up.
    const name = cmd.split(' ').pop();
    out(`package:${name}.other uid:10999\npackage:${name} uid:10123\n`);
  } else if (cmd.includes('cat /proc/net/')) {
    const net = JSON.parse(process.env.FAKE_ADB_NET || '{}');
    for (const table of ['tcp', 'tcp6', 'udp', 'udp6']) {
      out(`@@table ${table}\n  sl  local_address rem_address   st\n`);
      (net[table] || []).forEach(row => out(`${row}\n`));
    }
    out('@@end\n');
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
      state.started = false;
    } else if (/-(image|audio|video)\.\w+$/.test(rest[1])) {
      state.media = [...(state.media || []), fileOf(rest[1])];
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
