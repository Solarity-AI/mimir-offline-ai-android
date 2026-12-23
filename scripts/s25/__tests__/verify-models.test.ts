import childProcess from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {performance} from 'perf_hooks';
import {models} from '../../../e2e/fixtures/verified-candidates.json';
import {dependencies} from '../../../package.json';
import {
  exitRecords,
  checkout,
  chooseNext,
  collect,
  configFor,
  Offline,
  ready,
  withReconnect,
} from '../verify-models';
import type {Candidate} from '../verify-models';
import {runCli} from '../commands';

// Runs the fake adb with this Node, so the tests need no shell and no PATH.
jest.mock('child_process', () => {
  const real = jest.requireActual('child_process');
  return {
    ...real,
    spawnSync: (cmd: string, args: string[], options: object) => {
      if (cmd !== 'adb') {
        return real.spawnSync(cmd, args, options);
      }
      mockAdb.onCall?.(args);
      return real.spawnSync(process.execPath, [mockAdb.file, ...args], {
        ...options,
        env: {...process.env, ...mockAdb.env},
      });
    },
  };
});
const mockAdb: {
  file: string;
  env: Record<string, string>;
  onCall?: (args: string[]) => void;
} = {file: path.join(__dirname, 'fixtures/fake-adb.js'), env: {}};

const pool = (models as Candidate[]).filter(m => m.category === 'uncensored');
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

it('refuses a censored entry before it starts a test', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-models-'));
  const props = {
    'ro.kernel.qemu': '1',
    '/proc/meminfo': 'MemTotal: 6000000 kB',
  };
  const adb = jest
    .spyOn(childProcess, 'spawnSync')
    .mockImplementation((_, args) => {
      const stdout = props[args?.[args.length - 1] ?? ''] ?? '';
      return {status: 0, stdout, stderr: ''} as any;
    });
  const err = jest.fn();
  const flags = ['--model', 'c-small-01', '--device', 'test', '--out', out];
  try {
    expect(runCli(['verify-models', ...flags], {err, out: jest.fn()})).toBe(2);
    expect(err).toHaveBeenCalledWith('s25: No eligible model\n');
  } finally {
    adb.mockRestore();
    fs.rmSync(out, {recursive: true});
  }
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

describe('on a connected device', () => {
  let dir: string;
  let out: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-models-'));
    out = path.join(dir, 'out');
    jest.spyOn(Atomics, 'wait').mockReturnValue('timed-out');
  });
  afterEach(() => {
    jest.restoreAllMocks();
    mockAdb.onCall = undefined;
    fs.rmSync(dir, {recursive: true, force: true});
  });

  /** Every file of the results folder with its text. */
  const files = (): Record<string, string> =>
    Object.fromEntries(
      (fs.existsSync(out)
        ? (fs.readdirSync(out, {recursive: true}) as string[])
        : []
      )
        .filter(name => fs.statSync(path.join(out, name)).isFile())
        .map(name => [
          name.replaceAll('\\', '/'),
          fs.readFileSync(path.join(out, name), 'utf8'),
        ])
        .sort(),
    );
  const read = (name: string) => JSON.parse(files()[name + '.json']);
  const write = (name: string, data: object) => {
    const file = path.join(out, name + '.json');
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, JSON.stringify(data));
  };

  function verify(
    [model, maker, bytes]: readonly [string, string, number],
    plan: object,
    ...args: string[]
  ) {
    // Each device has its own state and call log, also when 2 run at once.
    const state = path.join(dir, model);
    const log = path.join(state, 'calls.log');
    fs.mkdirSync(state, {recursive: true});
    fs.rmSync(log, {force: true});
    const {env} = mockAdb;
    mockAdb.env = {
      FAKE_ADB_STATE: state,
      FAKE_ADB_FIXTURES: path.resolve('e2e/fixtures/s25-models.json'),
      FAKE_ADB_MODEL: model,
      FAKE_ADB_MAKER: maker,
      FAKE_ADB_MEM_KB: String(bytes / 1024),
      FAKE_ADB_CATALOG: JSON.stringify(plan),
    };
    const err = jest.fn();
    const print = jest.fn();
    const code = runCli(
      [
        'verify-models',
        '--device',
        'fake',
        '--limit',
        '1',
        '--out',
        out,
      ].concat(args),
      {err, out: print},
    );
    mockAdb.env = env;
    return {
      code,
      err: err.mock.calls.join(''),
      text: print.mock.calls.join(''),
      calls: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '',
    };
  }
  const GiB = 1024 ** 3;
  const pixel = ['Pixel 10', 'Google', 11 * GiB] as const;
  const a15 = ['SM-A155F', 'samsung', 5.5 * GiB] as const;
  const tablet = ['SM-X940', 'samsung', 11 * GiB] as const;

  // The harness accepted the first model code before the 3 test devices.
  it.each([
    ['SM-S938U1', 'samsung'],
    ['SM-S931B', 'samsung'],
    ['Pixel 10 Pro', 'Google'],
  ])('refuses %s: exit 2, 0 files, nothing sent to it', (model, maker) => {
    const run = verify([model, maker, 11 * GiB], {});
    expect(run.code).toBe(2);
    expect(run.err).toContain('Unsupported test device');
    expect(files()).toEqual({});
    expect(run.calls).toContain('getprop ro.product.model');
    expect(run.calls).not.toMatch(/push|mkdir|start-foreground-service/);
  });

  it.each(['medium', 'large'])(
    'gives a device below the %s mark 0 models of that card',
    card => {
      const run = verify(a15, {}, '--class', card);
      expect(run.code).toBe(2);
      expect(run.err).toContain('No eligible model');
      expect(files()).toEqual({});
      expect(run.calls).not.toMatch(/push|start-foreground-service/);
    },
  );

  it.each([
    [pixel, 'large-01', 'pixel-10', 'phone'],
    [a15, 'small-01', 'galaxy-a15', 'phone'],
    [tablet, 'medium-01', 'galaxy-tab-sm-x940', 'tablet'],
  ] as const)(
    'records the device and the engine of a full run on %j',
    (device, id, slug, kind) => {
      const run = verify(device, {}, '--model', id);
      expect(run.err).toBe('');
      expect(run.code).toBe(0);
      expect(read(slug + '/' + id)).toMatchObject({
        id,
        pass: true,
        device: {slug, kind, ramBytes: device[2]},
        engine: dependencies['llama.rn'],
      });
    },
    60000,
  );

  it('lets 2 devices run at the same time and resume in 1 results folder', () => {
    let during: ReturnType<typeof verify> | undefined;
    mockAdb.onCall = args => {
      // The Galaxy A15 starts and ends between 2 steps of the Pixel 10, which
      // wrote its config and did not send it yet.
      if (args.includes('push')) {
        mockAdb.onCall = undefined;
        during = verify(a15, {}, '--class', 'small');
      }
    };
    const first = verify(pixel, {}, '--class', 'small');
    expect([first.err, during?.err]).toEqual(['', '']);
    const names = ['bench-config', 'small-01', 'state', 'summary'];
    expect(Object.keys(files())).toEqual(
      ['galaxy-a15', 'pixel-10'].flatMap(slug =>
        names.map(name => `${slug}/${name}.json`),
      ),
    );
    expect(read('pixel-10/small-01').device.slug).toBe('pixel-10');
    expect(read('galaxy-a15/small-01').device.slug).toBe('galaxy-a15');

    for (const [device, slug, other] of [
      [a15, 'galaxy-a15', 'pixel-10'],
      [pixel, 'pixel-10', 'galaxy-a15'],
    ] as const) {
      const ofOther = () =>
        Object.entries(files()).filter(([name]) => name.startsWith(other));
      const before = ofOther();
      const next = verify(device, {}, '--class', 'small', '--resume');
      expect(next.err).toBe('');
      expect(next.text).toMatch(/^small-02 pass\n/);
      expect(read(slug + '/state').done).toEqual({
        'small-01': true,
        'small-02': true,
      });
      expect(ofOther()).toEqual(before);
    }
  }, 120000);

  it('refuses a results folder in the old layout and leaves it as it is', () => {
    const {commit} = checkout();
    write('state', {commit, device: 'pixel-10', done: {'small-01': true}});
    write('small-01', {id: 'small-01', pass: true});
    const before = files();
    for (const flags of [[], ['--resume']]) {
      const run = verify(pixel, {}, '--class', 'small', ...flags);
      expect(run.code).toBe(2);
      expect(run.err).toContain('old layout');
      expect(run.err).toContain('fresh output directory');
      expect(run.calls).toBe('');
      expect(files()).toEqual(before);
    }
  });

  it('never writes over a run of another commit or records it did not make', () => {
    const start = (...flags: string[]) => {
      const before = files();
      const run = verify(pixel, {}, '--class', 'small', ...flags);
      expect(run.code).toBe(2);
      expect(run.err).toContain('fresh output directory');
      expect(run.calls).not.toMatch(/push|start-foreground-service/);
      expect(files()).toEqual(before);
    };
    write('pixel-10/small-01', {id: 'small-01', checksum: 'other command'});
    start();
    start('--resume');
    const {commit} = checkout();
    write('pixel-10/state', {commit, device: 'pixel-10', done: {}});
    start();
    write('pixel-10/state', {commit: 'old', device: 'pixel-10', done: {}});
    start('--resume');
  });

  // Release 0.1.0-mvp.11 could not load small-09 on a phone, 2 times (#255).
  it.each([
    ['is refused by the engine', {outcome: 'error:load'}, 'error:load'],
    ['ends the app while it loads', {exit: 5}, 'killed'],
  ])(
    'records a model that %s and goes on with the next',
    (_, act, stop) => {
      const {commit} = checkout();
      const loaded = pool.slice(0, 8).map(({id}) => [id, true]);
      const done = Object.fromEntries(loaded);
      write('pixel-10/state', {commit, device: 'pixel-10', done});
      // The computer's clock can jump during a run of hours. This one cannot.
      jest
        .spyOn(performance, 'now')
        .mockReturnValue(4839000)
        .mockReturnValueOnce(1000);
      const plan = {'small-09': act};
      const flags = ['--class', 'small', '--resume', '--limit', '2'];
      const run = verify(pixel, plan, ...flags);
      expect(run.err).toBe('');
      expect(run.code).toBe(1);
      expect(run.text).toBe(
        'small-09 fail\nsmall-11 pass\n' +
          'pixel-10: 2 attempted, 1 passed, 1 failed in 4838 s\n',
      );
      expect(read('pixel-10/small-09')).toEqual({
        id: 'small-09',
        sha256: pool[8].sha256,
        pass: false,
        stop,
        device: {slug: 'pixel-10', kind: 'phone', ramBytes: 11 * GiB},
        app: {version: '1.0.0', commit, flavor: 'e2e'},
        engine: dependencies['llama.rn'],
        date: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
      });
      expect(read('pixel-10/small-11').pass).toBe(true);
      expect(read('pixel-10/summary')).toEqual({
        device: 'pixel-10',
        commit,
        runs: [
          {
            date: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
            seconds: 4838,
            attempted: 2,
            passed: 1,
            failed: 1,
          },
        ],
      });
    },
    120000,
  );

  it('keeps the results and sums up a run that stops with an error', () => {
    const plan = {'small-02': {drop: true}};
    const run = verify(pixel, plan, '--class', 'small', '--limit', '5');
    expect(run.code).toBe(2);
    expect(run.err).toContain('Device unavailable');
    expect(run.text).toMatch(
      /^small-01 pass\npixel-10: 2 attempted, 1 passed, 0 failed in \d+ s\n$/,
    );
    expect(read('pixel-10/small-01').pass).toBe(true);
    const stopped = {attempted: 2, passed: 1, failed: 0};
    expect(read('pixel-10/summary').runs).toMatchObject([stopped]);

    // The next run adds its own numbers and keeps these.
    const next = verify(pixel, {}, '--class', 'small', '--resume');
    expect(next.text).toContain('1 attempted, 1 passed, 0 failed in ');
    expect(read('pixel-10/summary').runs).toMatchObject([
      stopped,
      {attempted: 1, passed: 1, failed: 0},
    ]);
  }, 120000);
});
