import {models} from '../../../e2e/fixtures/verified-candidates.json';
import {
  exitRecords,
  chooseNext,
  collect,
  configFor,
  Offline,
  ready,
  withReconnect,
} from '../verify-models';
import type {Candidate} from '../verify-models';
import {runCli} from '../commands';

const pool = models as Candidate[];
const m = pool[0];
const stats = {peak: [300, 350, 320], killed: false, exits: 0};
const report = {
  ...m,
  runId: 'test',
  cleanup: true,
  outcome: 'complete',
  load: {
    seconds: 1,
    n_ctx: 4096,
    n_gpu_layers: 0,
    n_threads: 4,
    use_mmap: true,
    no_extra_bufts: true,
  },
  runs: ['tides', 'bread', 'bicycle'].map(prompt => ({
    prompt,
    chars: 5000,
    unique5: 0.6,
    stop: 'model_end',
    tokensPerSecond: 4,
    seconds: 350,
    promptTokens: 55,
    thinkingTokens: 0,
    answer: 'private',
  })),
};

it('sends exactly 1 file and 3 distinct prompts', () => {
  const cfg = configFor(m, 'test');
  expect(cfg.models).toHaveLength(1);
  expect(cfg.models[0].quants).toEqual([
    expect.objectContaining({sha256: m.sha256}),
  ]);
  expect(new Set(cfg.prompts).size).toBe(3);
});

it('drops raw text, model metadata and unrelated report fields', () => {
  const result = collect(m, 'test', report, stats);
  expect(result.pass).toBe(true);
  expect(JSON.stringify(result)).not.toMatch(/private|baseModel|runId/);
  expect(result.runs[1].peakRssMb).toBe(350);
});

it.each([
  {runId: 'old'},
  {sha256: 'wrong'},
  {cleanup: false},
  {load: {...report.load, n_ctx: 2048}},
  {runs: report.runs.slice().reverse()},
])('rejects stale, incomplete or mismatched evidence %j', patch => {
  expect(() => collect(m, 'test', {...report, ...patch}, stats)).toThrow();
});

it('requires 3 complete answers and uninterrupted execution', () => {
  const runs = report.runs.slice();
  runs[1] = {...runs[1], chars: 4999};
  expect(collect(m, 'test', {...report, runs}, stats).pass).toBe(false);
  expect(
    collect(m, 'test', {...report, runs: runs.slice(0, 1)}, stats).pass,
  ).toBe(false);
  expect(collect(m, 'test', report, {...stats, exits: 1}).pass).toBe(false);
  expect(collect(m, 'test', report, {...stats, killed: true}).pass).toBe(false);
});

it('retries the interrupted model, preserves previous results and uses ranked reserves', () => {
  const done: Record<string, boolean> = {};
  const ids: string[] = [];
  const reconnect = jest.fn(),
    wait = jest.fn();
  for (let i = 0; i < 2; i++) {
    withReconnect(
      () => {
        const next = chooseNext(pool, done)!;
        ids.push(next.id);
        if (ids.length === 2) {
          throw new Offline();
        }
        done[next.id] = i === 0;
      },
      reconnect,
      wait,
    );
  }
  expect(ids).toEqual(['small-01', 'small-02', 'small-02']);
  expect(wait).toHaveBeenCalledWith(60000);
  expect(reconnect).toHaveBeenCalledTimes(1);
  expect(chooseNext(pool, done)?.id).toBe('small-11');
  const excluded = pool.filter(c => c.excluded);
  expect(chooseNext(excluded, {})).toBeUndefined();
});

it('stops after 30 reconnect attempts and never retries a validation error', () => {
  const retry = jest.fn();
  const run = (cause: Error) => {
    const fail = () => {
      throw cause;
    };
    return () => withReconnect(fail, retry, jest.fn());
  };
  expect(run(new Offline())).toThrow();
  expect(retry).toHaveBeenCalledTimes(30);
  expect(run(new Error('invalid'))).toThrow('invalid');
  expect(retry).toHaveBeenCalledTimes(30);
});

it('enforces the battery, temperature and storage reserve before download', () => {
  const free = (kb: number) => 'dev 0 0 ' + kb + ' 0 /data';
  const ok = 'level: 30\ntemperature: 419';
  expect(ready(ok, free(533000), 20480000)).toBe(true);
  expect(ready(ok, free(532999), 20480000)).toBe(false);
  expect(ready('level: 29\ntemperature: 410', free(533000), 20480000)).toBe(
    false,
  );
  expect(
    ready('AC powered: true\ntemperature: 420', free(533000), 20480000),
  ).toBe(false);
});

it('validates the requested class before using adb', () => {
  const err = jest.fn();
  expect(
    runCli(['verify-models', '--class', 'unknown', '--resume'], {
      err,
      out: jest.fn(),
    }),
  ).toBe(2);
  expect(err).toHaveBeenCalledWith(expect.stringContaining('--class'));
});

it('distinguishes an empty Android exit history from an unreadable dump', () => {
  const header =
    'ACTIVITY MANAGER PROCESS EXIT INFO (dumpsys activity exit-info)\n';
  const empty =
    header +
    'Last Timestamp of Persistence Into Persistent Storage: 1969-12-31 18:00:00.000';
  expect(exitRecords(empty).size).toBe(0);
  expect(() => exitRecords('Permission Denial')).toThrow();
  expect(() => exitRecords(header)).toThrow();
  expect(() =>
    exitRecords('com.solarityai.mimir.e2e ApplicationExitInfo #1'),
  ).toThrow();
  expect(
    exitRecords(
      empty +
        '\ncom.solarityai.mimir.e2e ApplicationExitInfo #1 timestamp=2026-12-15 10:21:10.000 reason=3',
    ).size,
  ).toBe(1);
});
