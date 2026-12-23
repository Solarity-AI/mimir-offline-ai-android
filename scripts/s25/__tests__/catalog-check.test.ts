import {createHash} from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {initLlama} from 'llama.rn';
import appCatalog from '../../../e2e/fixtures/verified-candidates.json';
import {dependencies} from '../../../package.json';
import {runHeadless} from '../../../src/__automation__/catalogCheck';
import {
  checksum,
  isListed,
  problems,
  recordOf,
  refusal,
} from '../catalog-check';
import type {CatalogRecord, Entry, Rules} from '../catalog-check';
import {runCli} from '../commands';
import {TEST_DEVICES} from '../devices';

// Runs the fake adb in this process: a run needs about 20 calls per model.
jest.mock('child_process', () => {
  const real = jest.requireActual('child_process');
  const {compileFunction} = jest.requireActual('vm');
  return {
    ...real,
    spawnSync: (cmd: string, args: string[], options: object) => {
      if (cmd !== 'adb') {
        return real.spawnSync(cmd, args, options);
      }
      const result = {status: 0, stdout: '', stderr: ''};
      const exited = new Error('exit');
      const write = (key: 'stdout' | 'stderr') => ({
        write: (s: string) => {
          result[key] += s;
        },
      });
      const fake = {
        argv: ['node', 'adb', ...args],
        env: mockAdb.env,
        stdout: write('stdout'),
        stderr: write('stderr'),
        exit: (code: number) => {
          result.status = code;
          throw exited;
        },
      };
      try {
        compileFunction(mockAdb.source, ['process', 'require'])(fake, require);
      } catch (e) {
        if (e !== exited) {
          throw e;
        }
      }
      return result;
    },
  };
});
// The app's side of a round trip: its catalog, whose 1st entry takes every kind
// catalog-check.json has a file for, its folder and its downloads.
jest.mock('../../../e2e/fixtures/verified-candidates.json', () => {
  const root = '../../../e2e/fixtures/';
  const {media} = jest.requireActual(root + 'catalog-check.json');
  const real = jest.requireActual(root + 'verified-candidates.json');
  const [first, ...rest] = real.models;
  const pins = {size: 77, sha256: 'c'.repeat(64), revision: 'd'.repeat(40)};
  const file = {hfRepo: 'maker/model', hfFilename: 'mmproj.gguf', ...pins};
  const kindsIn = ['text', ...Object.keys(media ?? {})];
  const extra = {kindsIn, projector: media ? file : null, thinking: 'none'};
  return {...real, models: [{...first, ...extra}, ...rest]};
});
const mockDisk = new Map<string, any>();
jest.mock('@dr.pogodin/react-native-fs', () => ({
  ExternalDirectoryPath: 'app',
  DocumentDirectoryPath: 'private',
  mkdir: async () => {},
  exists: async (p: string) => mockDisk.has(p) || p === 'app/long-answer',
  readFile: async (p: string) => mockDisk.get(p).text,
  writeFile: async (p: string, text: string) => mockDisk.set(p, {text}),
  stat: async (p: string) => ({...mockDisk.get(p), isFile: () => true}),
  hash: async (p: string) => mockDisk.get(p).sha256,
  unlink: async (p: string) => mockDisk.delete(p),
  readDir: async (p: string) =>
    [...mockDisk.keys()].filter(name => name.startsWith(p + '/')),
}));
const mockSize = (sha256: string) =>
  [
    appCatalog.models[0],
    appCatalog.models[0].projector as Entry['projector'],
  ].find(pin => pin?.sha256 === sha256)?.size;
jest.mock('../../../src/specs/NativeDownloadModule', () => ({
  getActiveDownloads: async () => [],
  startDownload: async (_: string, {destination, sha256}: any) =>
    mockDisk.set(destination, {sha256, size: mockSize(sha256)}),
}));
const mockAdb = {
  source: fs
    .readFileSync(path.join(__dirname, 'fixtures/fake-adb.js'), 'utf8')
    .replace(/^#!.*/, ''),
  env: {} as Record<string, string>,
};

const sha = (data: string | Buffer) =>
  createHash('sha256').update(data).digest('hex');
const GiB = 1024 ** 3;
const pixel = ['Pixel 10', 'Google', 11 * GiB] as const;
const a15 = ['SM-A155F', 'samsung', 5.5 * GiB] as const;

const rules = {
  floors: {small: 4, medium: 3, large: 2},
  text: {prompt: 'secret question', minChars: 300},
  media: Object.fromEntries(
    ['image', 'audio', 'video'].map(kind => [
      kind,
      {
        file: kind + '.bin',
        size: kind.length,
        sha256: sha(kind),
        prompt: 'secret question',
        expect: 'word',
      },
    ]),
  ),
} as Rules;

const entry = (
  id: string,
  rank: number,
  kindsIn = ['text'],
  extra: object = {},
) =>
  ({
    id,
    sizeClass: id.split('-')[0],
    rank,
    star: false,
    excluded: false,
    hfModelId: 'maker/' + id,
    filename: id + '.gguf',
    size: 1000 + rank,
    sha256: sha(id),
    quant: 'Q4_K_M',
    category: 'uncensored',
    kindsIn,
    kindsOut: ['text'],
    projector:
      kindsIn.length > 1
        ? {
            hfRepo: 'maker/' + id,
            hfFilename: 'mmproj.gguf',
            size: 10,
            sha256: sha('mmproj' + id),
            revision: 'a'.repeat(40),
          }
        : null,
    thinking: 'none',
    ...extra,
  }) as Entry;

const models = [
  entry('small-01', 1),
  entry('small-02', 2),
  entry('small-03', 3, ['text', 'image']),
  entry('small-04', 4, ['text', 'image']),
  entry('small-05', 5, ['text'], {excluded: true}),
  entry('medium-01', 1),
  entry('medium-02', 2),
];
const none = {text: 0, image: 0, audio: 0, omni: 0};
const empty = {small: none, medium: none, large: none};
const catalog = {
  version: 2,
  seats: {
    censored: empty,
    uncensored: {
      small: {...none, text: 1, image: 1},
      medium: {...none, text: 1},
      large: none,
    },
  },
  models,
};

let dir: string;
let fixtures: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-check-test-'));
  fixtures = path.join(dir, 'fixtures');
  fs.mkdirSync(path.join(fixtures, 'catalog-media'), {recursive: true});
  fs.writeFileSync(
    path.join(fixtures, 'verified-candidates.json'),
    '{\n  "version": 2,\n  "seats": ' +
      JSON.stringify(catalog.seats) +
      ',\n  "models": [\n' +
      models
        .map(
          m =>
            '    ' + JSON.stringify(m).replace(/([:,])(?=["{[\dtfn])/g, '$1 '),
        )
        .join(',\n') +
      '\n  ]\n}\n',
  );
  fs.writeFileSync(
    path.join(fixtures, 'catalog-check.json'),
    JSON.stringify(rules),
  );
  for (const kind of ['image', 'audio', 'video']) {
    fs.writeFileSync(path.join(fixtures, 'catalog-media', kind + '.bin'), kind);
  }
  jest.spyOn(Atomics, 'wait').mockReturnValue('timed-out');
});
afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(dir, {recursive: true, force: true});
});

function check(
  [model, maker, bytes]: readonly [string, string, number],
  plan: object,
  ...args: string[]
) {
  const root = path.join(dir, 'out');
  const log = path.join(dir, 'calls.log');
  fs.rmSync(log, {force: true});
  mockAdb.env = {
    FAKE_ADB_STATE: dir,
    FAKE_ADB_FIXTURES: path.resolve('e2e/fixtures/s25-models.json'),
    FAKE_ADB_MODEL: model,
    FAKE_ADB_MAKER: maker,
    FAKE_ADB_MEM_KB: String(bytes / 1024),
    FAKE_ADB_CATALOG: JSON.stringify(plan),
  };
  let text = '';
  const print = (s: string) => {
    text += s;
  };
  const code = runCli(
    ['catalog-check', '--device', 'fake-serial', '--fixtures', fixtures]
      .concat(['--out', root])
      .concat(args),
    {out: print, err: print},
  );
  const names = fs.existsSync(root)
    ? (fs.readdirSync(root, {recursive: true}) as string[])
        .filter(name => name.endsWith('.json'))
        .map(name => name.replaceAll('\\', '/'))
        .sort()
    : [];
  return {
    code,
    text,
    names,
    record: (name: string): CatalogRecord =>
      JSON.parse(fs.readFileSync(path.join(root, name + '.json'), 'utf8')),
    calls: fs.readFileSync(log, 'utf8'),
  };
}

const about = {
  device: {slug: 'pixel-10', kind: 'phone' as const, ramBytes: 11 * GiB},
  app: {version: '1.0.0', commit: 'b'.repeat(40), flavor: 'e2e'},
  engine: '0.13.0-rc.11',
  date: '2026-01-02',
};
const load = {
  seconds: 1,
  n_ctx: 4096,
  n_threads: 4,
  use_mmap: true,
  n_gpu_layers: 0,
  no_extra_bufts: true,
};
const reply = (kind: string, extra: object = {}) => ({
  kind,
  chars: kind === 'text' ? 300 : 4,
  tokensPerSecond: 4,
  seconds: 9,
  promptTokens: 20,
  thinkingTokens: 0,
  stop: 'model_end',
  peakRssMb: 350,
  ...(kind === 'text' ? {} : {hit: true}),
  ...extra,
});
const runOf = (m: Entry, extra: object = {}) => ({
  outcome: 'complete',
  load,
  replies: m.kindsIn.map(kind => reply(kind)),
  newExits: [],
  ...extra,
});

describe('catalog-check on a connected device', () => {
  it('passes a good run and keeps measurements only', () => {
    const run = check(pixel, {}, '--model', 'small-03');
    expect(run.text).toContain('pixel-10: 11.8 GB of memory, cards: small,');
    expect(run.text).toContain('small-03 pass\n');
    expect(run.code).toBe(0);
    expect(run.names).toEqual(['pixel-10/small-03.json']);
    const record = run.record('pixel-10/small-03');
    const {id, hfModelId, filename, size, sha256, projector} = models[2];
    expect(record).toMatchObject({
      ...{id, hfModelId, filename, size, sha256, projector},
      device: {slug: 'pixel-10', kind: 'phone', ramBytes: 11 * GiB},
      app: {version: '1.0.0', flavor: 'e2e'},
      engine: dependencies['llama.rn'],
      outcome: 'complete',
      load,
      replies: [
        {kind: 'text', chars: 900, tokensPerSecond: 5, peakRssMb: 350},
        {kind: 'image', chars: 5, hit: true, peakRssMb: 350},
      ],
      newExits: [],
      pass: true,
    });
    expect(JSON.stringify(record)).not.toMatch(
      /private|secret|fake-serial|runId|sdcard|[A-Z]:\\/i,
    );
    expect(run.calls).toMatch(
      /push \S+image\.bin \S+\/files\/bench-source-[\w-]+-image\.bin/,
    );
    expect(run.calls).toContain('--es model mimir-catalog-check --es prompt');
    expect(run.calls).not.toMatch(/audio|video/);
  }, 120000);

  it('fails a slow, a wrong and a stopped model, and tests a reserve only then', () => {
    const plan = {
      'small-01': {text: {tokensPerSecond: 3.9}},
      'small-03': {image: {hit: false}},
      'small-04': {exit: 3},
    };
    const run = check(pixel, plan, '--class', 'small');
    expect(run.code).toBe(1);
    expect(run.text).toContain(
      'small-01 fail: 3.9 tokens per second, the floor is 4\nsmall-02 pass\n',
    );
    expect(run.text).toContain(
      'small-03 fail: the image reply lacks the expected word\n',
    );
    expect(run.text).toContain('process exit: low-memory; no image reply');
    expect(run.text).toContain('open: uncensored small image, 1 of 1 seats');
    expect(run.names).toHaveLength(4);
    expect(run.record('pixel-10/small-04')).toMatchObject({
      outcome: 'killed',
      newExits: ['low-memory'],
      replies: [{kind: 'text', chars: 900}],
      pass: false,
    });
  }, 120000);

  it('gives a device under the mark a record per model and loads nothing', () => {
    const run = check(a15, {}, '--class', 'medium');
    expect(run.code).toBe(0);
    expect(run.names).toEqual([
      'galaxy-a15/medium-01.json',
      'galaxy-a15/medium-02.json',
    ]);
    const record = run.record('galaxy-a15/medium-02');
    expect(record).toMatchObject({id: 'medium-02', skip: 'below-band'});
    expect(record).not.toHaveProperty('pass');
    expect(run.calls).not.toMatch(/push|start-foreground-service/);
  }, 60000);

  it('refuses a device outside the list: exit 2, 0 records', () => {
    const run = check(['SM-S938U1', 'samsung', 11 * GiB], {});
    expect(run.code).toBe(2);
    expect(run.text).toContain('Unsupported test device');
    expect(run.names).toEqual([]);
    expect(run.calls).not.toMatch(/push|mkdir|start-foreground-service/);
  }, 60000);

  it('continues with --resume after a dropped connection', () => {
    const plan = {'small-03': {drop: true}};
    const first = check(pixel, plan, '--class', 'small');
    expect(first.code).toBe(2);
    expect(first.names).toEqual(['pixel-10/small-01.json']);
    const fresh = check(pixel, {}, '--class', 'small');
    expect(fresh.code).toBe(2);
    expect(fresh.text).toContain('Use --resume');
    const second = check(pixel, {}, '--class', 'small', '--resume');
    expect(second.code).toBe(0);
    expect(second.names).toEqual([
      'pixel-10/small-01.json',
      'pixel-10/small-03.json',
    ]);
    expect(second.calls.match(/start-foreground-service/g)).toHaveLength(1);
  }, 120000);

  it.each([
    ['download', 'a download stopped'],
    ['media', 'a picture, sound or clip'],
    ['cleanup', 'the app could not remove'],
    ['other', 'unknown end'],
  ])(
    'stops without a record when the app ends with error:%s',
    (step, reason) => {
      const plan = {'small-01': {outcome: 'error:' + step}};
      const run = check(pixel, plan, '--model', 'small-01');
      expect(run.code).toBe(2);
      expect(run.text).toContain('small-01 could not be checked: ' + reason);
      expect(run.names).toEqual([]);
    },
    60000,
  );

  it('refuses a changed media file and an unknown model before the device', () => {
    fs.writeFileSync(path.join(fixtures, 'catalog-media/image.bin'), 'other');
    for (const [id, message] of [
      ['small-03', 'The image file does not match'],
      ['small-05', 'No eligible model'],
      ['small-01,nope', 'No eligible model'],
    ]) {
      const err = jest.fn();
      const flags = ['--device', 'x', '--fixtures', fixtures, '--model', id];
      expect(runCli(['catalog-check', ...flags], {err, out: jest.fn()})).toBe(
        2,
      );
      expect(err).toHaveBeenCalledWith(expect.stringContaining(message));
    }
  });
});

// The app's own code runs on the config and the files the command pushed, and
// the command reads the report it wrote. A name, a field or a stop reason that
// only 1 side knows fails here.
describe('the round trip with the code of the test app', () => {
  const [{id, kindsIn}] = appCatalog.models;
  const real = JSON.parse(
    fs.readFileSync('e2e/fixtures/catalog-check.json', 'utf8'),
  );
  const words = Object.values<any>(real.media ?? {}).map(file => file.expect);
  const engine = {
    getFormattedChat: async () => ({prompt: 'turn', media_paths: ['file']}),
    tokenize: async (text: string) => ({tokens: text.split(' ')}),
    initMultimodal: async () => true,
    completion: async () => ({
      content: words.join(' ') + ' The sky is blue.'.repeat(30),
      stopped_eos: true,
      timings: {predicted_per_second: 7.5},
    }),
    release: async () => {},
  };
  const roundTrip = async (patch: object, appRules = real) => {
    (initLlama as jest.Mock).mockResolvedValue({...engine, ...patch});
    fs.cpSync('e2e/fixtures', fixtures, {recursive: true});
    for (const [name, data] of [
      ['verified-candidates.json', appCatalog],
      ['catalog-check.json', appRules],
    ]) {
      fs.writeFileSync(path.join(fixtures, name), JSON.stringify(data));
    }
    const {calls} = check(pixel, {}, '--model', id);
    fs.rmSync(path.join(dir, 'out'), {recursive: true});
    const state = fs.readFileSync(path.join(dir, 'state.json'), 'utf8');
    const {config} = JSON.parse(state);
    mockDisk.clear();
    mockDisk.set('app/bench-config.json', {text: JSON.stringify(config)});
    for (const [, from, name] of calls.matchAll(
      / push (\S+) \S+\/files\/(bench-source\S+)/g,
    )) {
      const data = fs.readFileSync(from);
      mockDisk.set('app/' + name, {size: data.length, sha256: sha(data)});
    }
    let now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => (now += 9));
    await runHeadless(config.runId);
    clock.mockRestore();
    const file = `app/benchmark-report-${config.runId}.json`;
    const report = JSON.parse(mockDisk.get(file).text);
    expect(report.runId).toBe(config.runId);
    expect([...mockDisk.keys()]).toEqual(['app/bench-config.json', file]);
    return {report, ...check(pixel, {[id]: {report}}, '--model', id)};
  };

  it('keeps every count the app writes, kind by kind', async () => {
    const run = await roundTrip({});
    expect(run.text).toContain(id + ' pass\n');
    const {load: loaded, replies} = run.record('pixel-10/' + id);
    expect(loaded).toEqual(run.report.load);
    expect(replies!.map(r => r.kind)).toEqual(kindsIn);
    // Only the long-answer check reads unique5.
    run.report.replies.forEach((row: any) => delete row.unique5);
    expect(replies).toMatchObject(run.report.replies);
  }, 120000);

  it('records a reply that broke off as a fail', async () => {
    const run = await roundTrip({completion: async () => ({content: 'The'})});
    expect(run.text).toContain(id + ' fail: error:answer; ');
    expect(run.record('pixel-10/' + id)).toMatchObject({
      outcome: 'error:answer',
      load: run.report.load,
      replies: [{kind: 'text', chars: 3, stop: 'error'}],
      pass: false,
    });
  }, 120000);

  it('says that an app with another catalog-check.json is from another commit', async () => {
    const run = await roundTrip({}, {...real, floors: rules.floors, text: {}});
    expect(run.code).toBe(2);
    expect(run.text).toContain('the test app comes from another commit');
    expect(run.names).toEqual([]);
  }, 120000);
});

describe('the pass rules', () => {
  const text = entry('large-01', 1);
  const omni = entry('small-06', 6, ['text', 'image', 'audio', 'video']);
  const found = (m: Entry, run: object = {}) =>
    problems(m, rules, runOf(m, run));

  it('passes at the exact floor of each card with exactly 300 characters', () => {
    for (const [id, tokensPerSecond] of [
      ['small-01', 4],
      ['medium-01', 3],
      ['large-01', 2],
    ] as const) {
      const at = (speed: number | null) => ({
        replies: [reply('text', {tokensPerSecond: speed})],
      });
      expect(found(entry(id, 1), at(tokensPerSecond))).toEqual([]);
      expect(found(entry(id, 1), at(tokensPerSecond - 0.01))).toHaveLength(1);
      expect(found(entry(id, 1), at(null))).toHaveLength(1);
    }
    expect(found(omni)).toEqual([]);
  });

  it.each([
    ['299 characters', text, {replies: [reply('text', {chars: 299})]}],
    ['no reply', text, {replies: []}],
    ['a new exit', text, {newExits: ['crash']}],
    ['a load error', text, {outcome: 'error:load', load: null, replies: []}],
    ['1 thinking token', text, {replies: [reply('text', {thinkingTokens: 1})]}],
    [
      'an always thinking model that did not think',
      {...text, thinking: 'always'},
      {},
    ],
    [
      'a missing video reply',
      omni,
      {replies: ['text', 'image', 'audio'].map(kind => reply(kind))},
    ],
    [
      '1 kind without the word',
      omni,
      {
        replies: omni.kindsIn.map(kind =>
          reply(kind, kind === 'audio' ? {hit: false} : {}),
        ),
      },
    ],
  ])('fails %s', (_, m, run) => {
    expect(found(m, run)).not.toEqual([]);
    expect(recordOf(m, rules, about, runOf(m, run)).pass).toBe(false);
  });

  it('lets a model with a switch think or not', () => {
    const m = {...text, thinking: 'switch'};
    expect(found(m)).toEqual([]);
    expect(found(m, {replies: [reply('text', {thinkingTokens: 9})]})).toEqual(
      [],
    );
  });

  it('lists a model with 3 records, each a pass or below-band, at least 1 a pass', () => {
    const pass = recordOf(text, rules, about, runOf(text));
    const fail = recordOf(text, rules, about, runOf(text, {newExits: ['anr']}));
    const below = recordOf(text, rules, about);
    expect(isListed([pass, pass, pass])).toBe(true);
    expect(isListed([below, pass, below])).toBe(true);
    expect(isListed([below, below, below])).toBe(false);
    expect(isListed([pass, pass, undefined])).toBe(false);
    expect(isListed([pass, fail, pass])).toBe(false);
  });
});

describe('catalog-evidence', () => {
  const seal = (record: object) => ({...record, checksum: checksum(record)});
  const write = (slug: string, m: Entry, record: object, root = 'from') => {
    const file = path.join(dir, root, slug, m.id + '.json');
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, JSON.stringify(record));
    return file;
  };
  // 1 record per test device. The phone with little memory skips Medium.
  const make = (slug: string, m: Entry, speed = 5) => {
    const {kind} = TEST_DEVICES.find(d => d.slug === slug)!;
    const ramBytes = slug === 'galaxy-a15' ? 5.5 * GiB : 11 * GiB;
    const on = {...about, device: {slug, kind, ramBytes}};
    const replies = m.kindsIn.map(k => reply(k, {tokensPerSecond: speed}));
    return ramBytes < 7e9 && m.sizeClass === 'medium'
      ? recordOf(m, rules, on)
      : recordOf(m, rules, on, runOf(m, {replies}));
  };
  const all = (m: Entry, speed?: number) => {
    for (const {slug} of TEST_DEVICES) {
      write(slug, m, seal(make(slug, m, speed)));
    }
  };
  const evidence = (...args: string[]) => {
    let text = '';
    const print = (s: string) => {
      text += s;
    };
    const code = runCli(
      ['catalog-evidence', '--from', path.join(dir, 'from')]
        .concat(['--fixtures', fixtures, '--out', path.join(dir, 'kept')])
        .concat(args),
      {out: print, err: print},
    );
    return {code, text};
  };
  const file = () =>
    fs.readFileSync(path.join(fixtures, 'verified-candidates.json'), 'utf8');

  it('stars by seat and rank, and changes only those lines', () => {
    const [one, two, three, four, , medium] = models;
    all(one, 3); // too slow on every device: rank 2 takes the seat
    [two, three, four, medium].forEach(m => all(m));
    const before = file();
    expect(evidence().code).toBe(0);
    expect(file()).toBe(before);
    expect(fs.existsSync(path.join(dir, 'kept'))).toBe(false);

    const run = evidence('--write');
    expect(run).toEqual({code: 0, text: expect.not.stringContaining('open:')});
    const after = JSON.parse(file()).models as Entry[];
    expect(after.filter(m => m.star).map(m => m.id)).toEqual([
      'small-02',
      'small-03',
      'medium-01',
    ]);
    expect(after[1].testedOn).toEqual(
      ['Pixel 10', 'Galaxy A15', 'Samsung tablet SM-X940'].map(device => ({
        device,
        date: about.date,
        tokensPerSecond: 5,
      })),
    );
    // Below its mark a device proves nothing, so it has no line.
    expect(after[5].testedOn).toHaveLength(2);
    expect(after[0]).not.toHaveProperty('testedOn');
    const old = before.split('\n');
    const changed = file()
      .split('\n')
      .filter((line, i) => line !== old[i]);
    expect(changed).toHaveLength(3);
    expect(fs.readdirSync(path.join(dir, 'kept/pixel-10'))).toHaveLength(5);
    // The committed records stay the base of a later run with 1 new model.
    fs.rmSync(path.join(dir, 'from'), {recursive: true});
    all(one, 3);
    expect(evidence('--write').code).toBe(0);
    expect(JSON.parse(file()).models).toEqual(after);
  });

  it('refuses an edited record and leaves its seat open', () => {
    const [one, , three] = models;
    [one, three].forEach(m => all(m));
    const slow = seal(make('pixel-10', one, 3));
    write('pixel-10', one, {
      ...slow,
      pass: true,
      replies: [reply('text', {tokensPerSecond: 9})],
    });
    const run = evidence('--write');
    expect(run.code).toBe(1);
    expect(run.text).toContain('refused: pixel-10 small-01, it was edited');
    expect(run.text).toContain('missing: small-01 has no record of pixel-10');
    expect(run.text).toContain('open: uncensored small text, 1 of 1 seats');
    expect(run.text).toContain('open: uncensored medium text, 1 of 1 seats');
    expect(fs.existsSync(path.join(dir, 'kept/pixel-10/small-01.json'))).toBe(
      false,
    );
    expect(
      (JSON.parse(file()).models as Entry[]).filter(m => m.star),
    ).toHaveLength(1);
  });

  it.each([
    ['a changed pass', {pass: false}],
    ['another file', {sha256: sha('other')}],
    ['an unknown field', {serial: 'x'}],
    ['an emulator', {device: {...about.device, slug: 'emulator-8gb'}}],
    ['a date to come', {date: '2999-01-01'}],
    ['a skip on a device that holds the card', {skip: 'below-band'}],
  ])('refuses %s even with a new checksum', (_, patch) => {
    const [m] = models;
    const good = make('pixel-10', m);
    expect(refusal(m, rules, 'pixel-10', seal(good))).toBeNull();
    expect(
      refusal(m, rules, 'pixel-10', seal({...good, ...patch})),
    ).not.toBeNull();
  });

  it('ends with exit 2 when the folder holds no record', () => {
    fs.mkdirSync(path.join(dir, 'from'));
    expect(evidence('--write')).toEqual({
      code: 2,
      text: 's25: No valid record in the folder\n',
    });
  });
});
