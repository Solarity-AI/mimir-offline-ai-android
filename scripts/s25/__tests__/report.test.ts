/**
 * Report builder tests: evidence folders shaped like run-gates.sh output,
 * built from a real runner report (fixtures/runner-report.json).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  buildReport,
  countCrashes,
  filterCrashLog,
  loadRunEvidence,
  median,
  parseAttempts,
  renderMarkdown,
} from '../report';
import type {GateReport, RunnerReport, RunnerRow} from '../report';
import {GATE_PARAMS, parseFixtures} from '../gates';
import type {S25Model} from '../gates';
import {runCli} from '../commands';

const REPO = path.resolve(__dirname, '../../..');
const FIXTURES_FILE = path.join(REPO, 'e2e/fixtures/s25-models.json');
const fx = parseFixtures(JSON.parse(fs.readFileSync(FIXTURES_FILE, 'utf8')));
const template: RunnerReport = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures/runner-report.json'), 'utf8'),
);
const APP = 'com.example.app.e2e';
const model = (key: string) => fx.models.find(m => m.key === key) as S25Model;

function row(
  m: S25Model,
  backend: 'cpu' | 'gpu',
  over: Partial<RunnerRow> = {},
  id = m.id,
): RunnerRow {
  return {
    ...template.runs[0],
    model_id: id,
    quant: m.quant,
    requested_backend: backend,
    effective_backend: backend === 'gpu' ? 'opencl' : 'cpu',
    ...over,
  };
}

const report = (runs: RunnerRow[], outcome = 'complete'): RunnerReport => ({
  ...template,
  runs,
  outcome,
});

type Line = [string, string, string, string?, string?, string?];

interface GateFiles {
  lines: Line[];
  reports?: Record<string, RunnerReport | string>;
  crash?: string;
  skipped?: string;
}

/** Evidence for every gate, all passing. Tests override single gates. */
function passingGates(): Record<string, GateFiles> {
  const dl = model(fx.roles.download);
  const corrupt = model(fx.roles.corrupt);
  const cyc = model(fx.roles.cycles);
  const life = model(fx.roles.lifecycle);
  const cold = model(fx.roles['cold-load']);
  const provisioned = [
    ...new Set([
      fx.roles.download,
      ...fx.roles.benchmark,
      fx.roles.cycles,
      fx.roles['cold-load'],
      fx.roles.corrupt,
      fx.roles.lifecycle,
    ]),
  ].map(model);

  const benchLines: Line[] = [];
  const benchReports: Record<string, RunnerReport> = {};
  for (let p = 1; p <= GATE_PARAMS.benchmark.passes; p++) {
    const runs: RunnerRow[] = [];
    for (const key of fx.roles.benchmark) {
      for (const b of ['cpu', 'gpu'] as const) {
        runs.push(row(model(key), b, {pp_avg: 100 + p, tg_avg: 20 + p}));
      }
    }
    benchReports[`${p}-pass.json`] = report(runs);
    benchLines.push([String(p), 'pass', 'complete', `${p}-pass.json`]);
  }

  const cycleRuns: RunnerRow[] = [];
  for (let i = 1; i <= GATE_PARAMS.cycles.entries; i++) {
    for (const b of GATE_PARAMS.cycles.backends) {
      cycleRuns.push(row(cyc, b as 'cpu' | 'gpu', {}, `cycle-${i}`));
    }
  }

  const coldLines: Line[] = [];
  const coldReports: Record<string, RunnerReport> = {};
  for (let i = 1; i <= GATE_PARAMS['cold-load'].count; i++) {
    coldReports[`${i}-cold.json`] = report([
      row(cold, 'cpu', {init_ms: 4000 + i, tg_avg: 8}),
    ]);
    coldLines.push([String(i), 'cold', 'complete', `${i}-cold.json`]);
  }

  const dlLines: Line[] = [];
  for (let i = 1; i <= GATE_PARAMS.download.interruptions; i++) {
    dlLines.push([
      String(i),
      'interrupt',
      'interrupted',
      '-',
      '-',
      'downloading',
    ]);
  }
  dlLines.push(['21', 'final', 'complete', 'final.json', dl.sha256]);

  const corruptLines: Line[] = [];
  const corruptReports: Record<string, RunnerReport> = {};
  GATE_PARAMS.corrupt.cases.forEach((kase, i) => {
    const bad = String(i + 1).repeat(64);
    const name = `${i + 1}-${kase}.json`;
    corruptReports[name] = report([
      row(corrupt, 'cpu', {
        status: 'failed',
        pp_avg: null,
        tg_avg: null,
        error: 'Failed to load model',
      }),
    ]);
    corruptLines.push([
      String(i + 1),
      kase,
      'complete',
      name,
      bad,
      `mutated=${bad}`,
    ]);
  });

  return {
    download: {
      lines: dlLines,
      reports: {'final.json': report([row(dl, 'cpu')])},
    },
    models: {
      lines: [
        ['1', 'provision', 'complete', '1-provision.json'],
        ...provisioned.map(
          (m, i): Line => [
            String(i + 2),
            `model:${m.key}`,
            'done',
            '-',
            m.sha256,
          ],
        ),
      ],
      reports: {
        '1-provision.json': report(provisioned.map(m => row(m, 'cpu'))),
      },
    },
    benchmark: {lines: benchLines, reports: benchReports},
    cycles: {
      lines: [['1', 'cycles', 'complete', '1-cycles.json']],
      reports: {'1-cycles.json': report(cycleRuns)},
    },
    'cold-load': {lines: coldLines, reports: coldReports},
    corrupt: {lines: corruptLines, reports: corruptReports},
    lifecycle: {
      lines: [
        ['1', 'background', 'done'],
        ['2', 'screen-off', 'done'],
        ['3', 'run', 'complete', '3-run.json'],
      ],
      reports: {
        '3-run.json': report(
          Array.from({length: GATE_PARAMS.lifecycle.cells}, (_, i) =>
            row(life, 'cpu', {}, `life-${i + 1}`),
          ),
        ),
      },
    },
  };
}

const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) {
    fs.rmSync(d, {recursive: true, force: true});
  }
});

function writeRun(
  gates: Record<string, GateFiles | undefined>,
  env: Record<string, string> = {},
): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's25-report-'));
  tmpDirs.push(dir);
  const allEnv = {
    APP_ID: APP,
    GATES: 'download models benchmark cycles cold-load corrupt lifecycle',
    BACKENDS: 'cpu,gpu',
    DEVICE_MODEL: 'SM-S931B',
    ANDROID_RELEASE: '15',
    ANDROID_SDK: '35',
    COMMIT: 'abc1234',
    LLAMA_RN_VERSION: '0.13.0',
    STARTED_AT: '2026-12-01T10:00:00Z',
    FINISHED_AT: '2026-12-01T12:00:00Z',
    ...env,
  };
  fs.writeFileSync(
    path.join(dir, 'run.env'),
    Object.entries(allEnv)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n'),
  );
  fs.copyFileSync(FIXTURES_FILE, path.join(dir, 'fixtures.json'));
  for (const [id, g] of Object.entries(gates)) {
    if (!g) {
      continue;
    }
    const gdir = path.join(dir, 'gates', id);
    fs.mkdirSync(path.join(gdir, 'reports'), {recursive: true});
    fs.writeFileSync(
      path.join(gdir, 'attempts.tsv'),
      g.lines
        .map(l =>
          [l[0], l[1], l[2], l[3] ?? '-', l[4] ?? '-', l[5] ?? '-'].join('\t'),
        )
        .join('\n') + '\n',
    );
    for (const [name, r] of Object.entries(g.reports ?? {})) {
      fs.writeFileSync(
        path.join(gdir, 'reports', name),
        typeof r === 'string' ? r : JSON.stringify(r),
      );
    }
    fs.writeFileSync(path.join(gdir, 'crash.log'), g.crash ?? '');
    if (g.skipped) {
      fs.writeFileSync(path.join(gdir, 'skipped'), g.skipped);
    }
  }
  return dir;
}

function build(dir: string, baseline = null as unknown): GateReport {
  return buildReport(loadRunEvidence(dir), {
    baseline: baseline as never,
    baselineName: 'galaxy-s25-sm8750.json',
    now: '2026-12-01T12:00:01Z',
  }).report;
}

const gateOf = (r: GateReport, id: string) => r.gates.find(g => g.id === id)!;

const TOMBSTONE = [
  'F DEBUG   : *** *** *** *** *** *** *** *** *** *** *** *** *** *** *** ***',
  `F DEBUG   : pid: 4242, tid: 4300, name: mqt_native  >>> ${APP} <<<`,
  'F DEBUG   : signal 11 (SIGSEGV), code 1 (SEGV_MAPERR), fault addr 0x0',
].join('\n');

describe('s25 gate report', () => {
  it('passes a run where every gate has full evidence', () => {
    const r = build(writeRun(passingGates()));
    expect(r.gates.map(g => [g.id, g.status])).toEqual([
      ['download', 'pass'],
      ['models', 'pass'],
      ['benchmark', 'pass'],
      ['cycles', 'pass'],
      ['cold-load', 'pass'],
      ['corrupt', 'pass'],
      ['lifecycle', 'pass'],
    ]);
    expect(r.overall).toBe('pass');
    expect(r.device.model).toBe('SM-S931B');
    expect(r.benchmark?.baseline).toBe('none');
    expect(gateOf(r, 'cycles').metrics.ok_cycles).toBe(100);
    expect(gateOf(r, 'cold-load').metrics.init_ms_median).toBe(4005.5);
  });

  it('takes the median of the 5 benchmark passes, not the mean', () => {
    const gates = passingGates();
    const pp = [90, 110, 100, 300, 95];
    gates.benchmark.lines.forEach((l, i) => {
      const rep = gates.benchmark.reports![l[3]!] as RunnerReport;
      rep.runs = rep.runs.map(x => ({...x, pp_avg: pp[i]}));
    });
    const r = build(writeRun(gates));
    for (const c of r.benchmark!.cells) {
      expect(c.pp_median).toBe(100);
      expect(c.pp_samples).toHaveLength(5);
    }
  });

  it('fails the benchmark when a pass is missing or a cell failed', () => {
    const gates = passingGates();
    gates.benchmark.lines.pop();
    let g = gateOf(build(writeRun(gates)), 'benchmark');
    expect(g.status).toBe('fail');
    expect(g.summary).toMatch(/4 of 5 passes/);

    const gates2 = passingGates();
    const first = gates2.benchmark.reports!['1-pass.json'] as RunnerReport;
    first.runs[1] = {
      ...first.runs[1],
      status: 'failed',
      error: 'backend-mismatch:gpu:cpu',
    };
    g = gateOf(build(writeRun(gates2)), 'benchmark');
    expect(g.status).toBe('fail');
    expect(g.problems.join(' ')).toMatch(/gpu: 4 of 5 runs ok/);
  });

  it('compares the medians with a committed baseline', () => {
    const dir = writeRun(passingGates());
    const {median: med} = buildReport(loadRunEvidence(dir));
    const same = build(dir, med);
    expect(gateOf(same, 'benchmark').status).toBe('pass');
    expect(same.benchmark?.baseline_pass).toBe(true);

    const faster = {
      ...med!,
      runs: med!.runs.map(x => ({...x, pp_avg: (x.pp_avg ?? 0) * 2})),
    };
    const slow = build(dir, faster);
    expect(gateOf(slow, 'benchmark').status).toBe('fail');
    expect(slow.benchmark?.flagged.length).toBe(4);
  });

  it('fails cycles on a native crash of the app and ignores other apps', () => {
    const gates = passingGates();
    gates.cycles.crash = TOMBSTONE;
    expect(gateOf(build(writeRun(gates)), 'cycles').status).toBe('fail');

    const other = passingGates();
    other.cycles.crash = TOMBSTONE.replace(APP, 'com.other.app');
    expect(gateOf(build(writeRun(other)), 'cycles').status).toBe('pass');
  });

  it('fails cycles with 99 of 100 ok and names the first error', () => {
    const gates = passingGates();
    const rep = gates.cycles.reports!['1-cycles.json'] as RunnerReport;
    rep.runs[57] = {
      ...rep.runs[57],
      status: 'failed',
      error: 'context init failed',
    };
    const g = gateOf(build(writeRun(gates)), 'cycles');
    expect(g.status).toBe('fail');
    expect(g.summary).toContain('99 of 100');
    expect(g.summary).toContain('context init failed');
  });

  it('needs 20 interruptions during a live download and a verified file', () => {
    const gates = passingGates();
    gates.download.lines[3][5] = 'not-downloading';
    let g = gateOf(build(writeRun(gates)), 'download');
    expect(g.status).toBe('fail');
    expect(g.summary).toMatch(/19 of 20/);

    const bad = passingGates();
    bad.download.lines[20][4] = 'f'.repeat(64);
    g = gateOf(build(writeRun(bad)), 'download');
    expect(g.status).toBe('fail');
    expect(g.problems.join(' ')).toMatch(/pinned SHA-256/);
  });

  it('fails corrupt when a changed file loads, passes when it was replaced', () => {
    const gates = passingGates();
    const corrupt = model(fx.roles.corrupt);
    const loaded = report([row(corrupt, 'cpu')]);
    gates.corrupt.reports!['4-flipped.json'] = loaded;
    let r = build(writeRun(gates));
    expect(gateOf(r, 'corrupt').status).toBe('fail');
    expect(gateOf(r, 'corrupt').metrics.flipped).toBe('loaded');

    const replaced = passingGates();
    replaced.corrupt.reports!['4-flipped.json'] = loaded;
    replaced.corrupt.lines[3][4] = corrupt.sha256;
    r = build(writeRun(replaced));
    expect(gateOf(r, 'corrupt').status).toBe('pass');
    expect(gateOf(r, 'corrupt').metrics.flipped).toBe('replaced');
  });

  it('fails corrupt when the file on the phone was never changed', () => {
    const gates = passingGates();
    gates.corrupt.lines[0][5] = `mutated=${model(fx.roles.corrupt).sha256}`;
    const g = gateOf(build(writeRun(gates)), 'corrupt');
    expect(g.status).toBe('fail');
    expect(g.metrics.truncated).toBe('not changed');
  });

  it('needs 10 of 10 cold loads', () => {
    const gates = passingGates();
    gates['cold-load'].lines.pop();
    const g = gateOf(build(writeRun(gates)), 'cold-load');
    expect(g.status).toBe('fail');
    expect(g.summary).toMatch(/9 of 10/);
  });

  it('fails lifecycle when the app is gone after screen-off', () => {
    const gates = passingGates();
    gates.lifecycle.lines[1] = [
      '2',
      'screen-off',
      'failed',
      '-',
      '-',
      'app gone',
    ];
    gates.lifecycle.lines[2] = ['3', 'run', 'died', '3-run.json'];
    const g = gateOf(build(writeRun(gates)), 'lifecycle');
    expect(g.status).toBe('fail');
    expect(g.problems.join(' ')).toMatch(/screen-off/);
    expect(g.problems.join(' ')).toMatch(/died/);
  });

  it('marks missing or skipped gates not_run and fails the run', () => {
    const gates = passingGates();
    delete (gates as Record<string, unknown>).lifecycle;
    gates.corrupt = {lines: [], skipped: 'model is not on the phone'};
    const r = build(writeRun(gates));
    expect(gateOf(r, 'lifecycle').status).toBe('not_run');
    expect(gateOf(r, 'corrupt').status).toBe('not_run');
    expect(gateOf(r, 'corrupt').summary).toBe('model is not on the phone');
    expect(r.overall).toBe('fail');
  });

  it('only reports the selected gates', () => {
    const r = build(writeRun(passingGates(), {GATES: 'models cycles'}));
    expect(r.gates.map(g => g.id)).toEqual(['models', 'cycles']);
    expect(r.benchmark).toBeUndefined();
    expect(r.overall).toBe('pass');
  });

  it('fails a gate whose report is not valid JSON instead of throwing', () => {
    const gates = passingGates();
    gates.cycles.reports!['1-cycles.json'] = '{"runs": [';
    const g = gateOf(build(writeRun(gates)), 'cycles');
    expect(g.status).toBe('fail');
  });

  it('renders every gate with its result in Markdown', () => {
    const gates = passingGates();
    gates.cycles.crash = TOMBSTONE;
    const md = renderMarkdown(build(writeRun(gates)));
    expect(md).toContain('**Overall: FAIL**');
    expect(md).toMatch(/100 load\/generate\/unload cycles.*\| FAIL \|/);
    expect(md).toMatch(/Background\/foreground and screen-off pass \| PASS \|/);
    expect(md).toContain('No baseline yet');
  });
});

describe('s25 report helpers', () => {
  it('computes medians for odd, even and empty lists', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNull();
  });

  it('counts native and Java crashes of one app only', () => {
    const log = [
      TOMBSTONE,
      'E AndroidRuntime: FATAL EXCEPTION: main',
      `E AndroidRuntime: Process: ${APP}, PID: 4242`,
      'E AndroidRuntime: Process: com.other.app, PID: 1',
    ].join('\n');
    expect(countCrashes(log, APP)).toEqual({native: 1, java: 1});
    expect(countCrashes(null, APP)).toEqual({native: 0, java: 0});
  });

  it("keeps only the app's crash blocks from a threadtime crash dump", () => {
    const log = [
      '--------- beginning of crash',
      '12-01 10:00:00.100  7001  7001 F DEBUG   : *** *** *** *** *** ***',
      `12-01 10:00:00.101  7001  7001 F DEBUG   : pid: 4242, tid: 4300, name: mqt_native  >>> ${APP} <<<`,
      '12-01 10:00:00.102  7001  7001 F DEBUG   :       #00 pc 0004f2a8  libllama.so',
      '12-01 10:01:00.100  7100  7100 F DEBUG   : *** *** *** *** *** ***',
      '12-01 10:01:00.101  7100  7100 F DEBUG   : pid: 99, tid: 99, name: mail  >>> com.other.mail <<<',
      '12-01 10:02:00.100  5000  5000 E AndroidRuntime: FATAL EXCEPTION: main',
      `12-01 10:02:00.101  5000  5000 E AndroidRuntime: Process: ${APP}, PID: 5000`,
    ].join('\n');
    const kept = filterCrashLog(log, APP);
    expect(kept).toContain('libllama.so');
    expect(kept).toContain('FATAL EXCEPTION');
    expect(kept).not.toContain('com.other.mail');
    expect(kept).not.toContain('beginning of crash');
    expect(countCrashes(kept, APP)).toEqual({native: 1, java: 1});
    expect(filterCrashLog('', APP)).toBe('');
  });

  it('parses attempts with empty columns', () => {
    expect(parseAttempts('1\tpass\tcomplete\t1-pass.json\t-\t-\n\n')).toEqual([
      {
        attempt: 1,
        case: 'pass',
        wait: 'complete',
        report: '1-pass.json',
        sha256: null,
        note: null,
      },
    ]);
  });
});

describe('s25 cli report', () => {
  const io = () => {
    const out: string[] = [];
    const err: string[] = [];
    return {
      out,
      err,
      io: {out: (s: string) => out.push(s), err: (s: string) => err.push(s)},
    };
  };

  it('writes report.json, report.md and the median report; exit 0 on pass', () => {
    const dir = writeRun(passingGates());
    const t = io();
    expect(
      runCli(['report', '--in', dir, '--fixtures', FIXTURES_FILE], t.io),
    ).toBe(0);
    const json = JSON.parse(
      fs.readFileSync(path.join(dir, 'report.json'), 'utf8'),
    );
    expect(json.overall).toBe('pass');
    expect(fs.readFileSync(path.join(dir, 'report.md'), 'utf8')).toContain(
      'Overall: PASS',
    );
    const med = JSON.parse(
      fs.readFileSync(path.join(dir, 'benchmark-median.json'), 'utf8'),
    );
    expect(med.version).toBe('1.1');
    expect(med.bench).toEqual({pp: 512, tg: 128, pl: 1, nr: 1});
    expect(med.runs).toHaveLength(4);
  });

  it('exits 1 when a gate fails and 2 on bad input', () => {
    const gates = passingGates();
    gates.cycles.crash = TOMBSTONE;
    expect(runCli(['report', '--in', writeRun(gates)], io().io)).toBe(1);
    const t = io();
    expect(runCli(['report'], t.io)).toBe(2);
    expect(t.err.join('')).toMatch(/--in/);
  });
});
