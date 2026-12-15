import {KeyValueStorage, Quarantine} from '../quarantine';
import {
  classifyLeftover,
  EXIT_REASON,
  ExitRecord,
  IMPORTANCE_VISIBLE,
  LeftoverVerdict,
  LoadAttempt,
  LoadSentinel,
  parseSentinel,
  SentinelFile,
  SentinelRecord,
} from '../sentinel';

class MemoryStorage implements KeyValueStorage {
  data = new Map<string, string>();
  getItem = async (key: string) => this.data.get(key) ?? null;
  setItem = async (key: string, value: string) => {
    this.data.set(key, value);
  };
  removeItem = async (key: string) => {
    this.data.delete(key);
  };
}

/** One file on a fake disk that outlives a `LoadSentinel` (a process). */
class MemoryFile implements SentinelFile {
  text: string | null = null;
  read = jest.fn(async () => this.text);
  write = jest.fn(async (text: string) => {
    this.text = text;
  });
  remove = jest.fn(async () => {
    this.text = null;
  });
}

const APP = '1.25.1';
const T0 = 1_000_000;

const ATTEMPT: LoadAttempt = {
  modelSha256: 'id:model-a:1000',
  backend: 'opencl',
  nGpuLayers: 99,
  ctx: 4096,
  fingerprint: 'build-1|llama.rn:1',
};

const sentinel = (over: Partial<SentinelRecord> = {}): SentinelRecord => ({
  v: 1,
  ...ATTEMPT,
  appVersion: APP,
  phase: 'loading',
  at: T0,
  ...over,
});

const exit = (reason: number, over: Partial<ExitRecord> = {}): ExitRecord => ({
  reason,
  importance: 100,
  timestamp: T0 + 10,
  ...over,
});

describe('parseSentinel', () => {
  it('reads back what the sentinel writes', () => {
    expect(parseSentinel(JSON.stringify(sentinel()))).toEqual(sentinel());
  });

  it.each([
    ['not JSON', 'Some default content'],
    ['null', 'null'],
    ['an array', '[]'],
    ['another version', JSON.stringify(sentinel({v: 2 as 1}))],
    ['an unknown backend', JSON.stringify(sentinel({backend: 'npu' as 'cpu'}))],
    ['an unknown phase', JSON.stringify(sentinel({phase: 'done' as 'loaded'}))],
    ['a missing field', JSON.stringify({...sentinel(), at: undefined})],
  ])('rejects %s', (_label, raw) => {
    expect(parseSentinel(raw)).toBeNull();
  });
});

describe('classifyLeftover', () => {
  // Every ApplicationExitInfo reason, for a death while initLlama ran and for
  // a death after it returned but before the first token.
  const table: Array<
    [keyof typeof EXIT_REASON, LeftoverVerdict, LeftoverVerdict]
  > = [
    ['UNKNOWN', q('killed-mid-load'), no()],
    ['EXIT_SELF', q('killed-mid-load'), no()],
    ['SIGNALED', q('killed-mid-load'), no()],
    ['LOW_MEMORY', q('low-memory'), q('low-memory')],
    ['CRASH', q('crash'), q('crash')],
    ['CRASH_NATIVE', q('native-crash'), q('native-crash')],
    ['ANR', q('killed-mid-load'), no()],
    ['INITIALIZATION_FAILURE', q('killed-mid-load'), no()],
    ['PERMISSION_CHANGE', q('killed-mid-load'), no()],
    ['EXCESSIVE_RESOURCE_USAGE', q('killed-mid-load'), no()],
    ['USER_REQUESTED', q('killed-mid-load'), no()],
    ['USER_STOPPED', q('killed-mid-load'), no()],
    ['DEPENDENCY_DIED', q('killed-mid-load'), no()],
    ['OTHER', q('killed-mid-load'), no()],
    ['FREEZER', q('killed-mid-load'), no()],
    ['PACKAGE_STATE_CHANGE', q('killed-mid-load'), no()],
    ['PACKAGE_UPDATED', q('killed-mid-load'), no()],
  ];

  function q(cause: string): LeftoverVerdict {
    return {quarantine: true, cause} as LeftoverVerdict;
  }
  function no(): LeftoverVerdict {
    return {quarantine: false, why: 'exit-reason'};
  }

  it('covers every exit reason', () => {
    expect(table.map(([name]) => name).sort()).toEqual(
      Object.keys(EXIT_REASON).sort(),
    );
  });

  it.each(table)('%s', (name, whileLoading, whileLoaded) => {
    const record = exit(EXIT_REASON[name]);
    expect(classifyLeftover(sentinel(), [record], APP)).toEqual({
      ...whileLoading,
      exit: record,
    });
    expect(
      classifyLeftover(sentinel({phase: 'loaded'}), [record], APP),
    ).toEqual({...whileLoaded, exit: record});
  });

  it('does not blame a loaded model reclaimed in the background', () => {
    const background = exit(EXIT_REASON.LOW_MEMORY, {importance: 400});
    expect(
      classifyLeftover(sentinel({phase: 'loaded'}), [background], APP),
    ).toEqual({quarantine: false, why: 'exit-reason', exit: background});
    // ...but does while it was loading, and while the user could see it.
    expect(classifyLeftover(sentinel(), [background], APP)).toMatchObject({
      quarantine: true,
      cause: 'low-memory',
    });
    const visible = exit(EXIT_REASON.LOW_MEMORY, {
      importance: IMPORTANCE_VISIBLE,
    });
    expect(
      classifyLeftover(sentinel({phase: 'loaded'}), [visible], APP),
    ).toMatchObject({quarantine: true, cause: 'low-memory'});
  });

  it.each([
    ['no exit history (below Android 11)', null],
    ['an empty history', []],
    ['only exits older than the sentinel', [exit(5, {timestamp: T0 - 1})]],
  ])('relies on the sentinel alone with %s', (_label, history) => {
    for (const phase of ['loading', 'loaded'] as const) {
      expect(classifyLeftover(sentinel({phase}), history, APP)).toEqual({
        quarantine: true,
        cause: 'sentinel-only',
      });
    }
  });

  it('uses the newest exit at or after the sentinel', () => {
    const history = [
      exit(EXIT_REASON.USER_REQUESTED, {timestamp: T0 - 50}),
      exit(EXIT_REASON.CRASH_NATIVE, {timestamp: T0 + 20}),
      exit(EXIT_REASON.USER_REQUESTED, {timestamp: T0 + 5}),
    ];
    expect(
      classifyLeftover(sentinel({phase: 'loaded'}), history, APP),
    ).toMatchObject({quarantine: true, cause: 'native-crash'});
    expect(
      classifyLeftover(
        sentinel({phase: 'loaded'}),
        [exit(EXIT_REASON.CRASH_NATIVE, {timestamp: T0})],
        APP,
      ),
    ).toMatchObject({quarantine: true, cause: 'native-crash'});
  });

  it('never quarantines CPU, the last rung', () => {
    expect(
      classifyLeftover(
        sentinel({backend: 'cpu'}),
        [exit(EXIT_REASON.CRASH_NATIVE)],
        APP,
      ),
    ).toMatchObject({quarantine: false, why: 'cpu'});
  });

  it('gives the backend another try after an app update', () => {
    expect(
      classifyLeftover(
        sentinel({appVersion: '1.25.0'}),
        [exit(EXIT_REASON.CRASH_NATIVE)],
        APP,
      ),
    ).toMatchObject({quarantine: false, why: 'app-updated'});
  });
});

describe('LoadSentinel', () => {
  let file: MemoryFile;
  let storage: MemoryStorage;
  let history: ExitRecord[] | null;
  let platform: string;
  let clock: number;
  let warn: jest.SpyInstance;
  let log: jest.SpyInstance;

  /** A new app process on the same disk and storage. */
  const launch = (over: {exitHistory?: () => Promise<never>} = {}) => {
    const quarantine = new Quarantine({storage, now: () => clock});
    const s = new LoadSentinel({
      platform: () => platform,
      file,
      exitHistory: over.exitHistory ?? (async () => history),
      quarantine,
      appVersion: () => APP,
      now: () => clock,
    });
    return {sentinel: s, quarantine};
  };

  beforeEach(() => {
    file = new MemoryFile();
    storage = new MemoryStorage();
    history = null;
    platform = 'android';
    clock = T0;
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    log = jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
    log.mockRestore();
  });

  it('writes every spec field before a load attempt', async () => {
    const {sentinel: s} = launch();
    await s.arm(ATTEMPT);
    expect(JSON.parse(file.text!)).toEqual(sentinel());
    expect(s.current).toEqual(sentinel());
  });

  it('keeps the sentinel through the load and clears it on the first token', async () => {
    const {sentinel: s} = launch();
    await s.arm(ATTEMPT);
    await s.markLoaded();
    expect(parseSentinel(file.text!)?.phase).toBe('loaded');
    await s.disarm();
    expect(file.text).toBeNull();
    expect(s.current).toBeNull();
    // Later tokens cost no file work.
    await s.disarm();
    await s.markLoaded();
    expect(file.remove).toHaveBeenCalledTimes(1);
    expect(file.write).toHaveBeenCalledTimes(2);
  });

  it('clears the sentinel on a clean load failure; nothing is blamed next start', async () => {
    const first = launch();
    await first.sentinel.arm(ATTEMPT);
    await first.sentinel.disarm();

    const next = launch();
    expect(await next.sentinel.recover()).toBeNull();
    expect(await next.quarantine.list()).toEqual([]);
  });

  it('quarantines the backend a crashed load left behind and clears the file', async () => {
    await launch().sentinel.arm(ATTEMPT); // the process dies here
    clock = T0 + 60_000;
    history = [exit(EXIT_REASON.CRASH_NATIVE)];

    const next = launch();
    expect(await next.sentinel.recover()).toEqual({
      backend: 'opencl',
      modelSha256: ATTEMPT.modelSha256,
      cause: 'native-crash',
    });
    expect(file.text).toBeNull();
    // A third process (same storage) still skips the backend.
    const third = launch();
    expect(await third.quarantine.list()).toEqual([
      {
        fingerprint: ATTEMPT.fingerprint,
        modelSha256: ATTEMPT.modelSha256,
        backend: 'opencl',
        nGpuLayers: 99,
        reason: 'native-crash',
        at: T0 + 60_000,
      },
    ]);
    expect(
      await third.quarantine.backendsFor(
        ATTEMPT.fingerprint,
        ATTEMPT.modelSha256,
      ),
    ).toEqual(new Set(['opencl']));
    expect(await third.sentinel.recover()).toBeNull();
  });

  it('relies on the sentinel alone when the exit history read fails', async () => {
    await launch().sentinel.arm(ATTEMPT);
    const next = launch({
      exitHistory: async () => {
        throw new Error('no module');
      },
    });
    expect(await next.sentinel.recover()).toMatchObject({
      cause: 'sentinel-only',
    });
  });

  it('drops an idle loaded model swiped away without blaming it', async () => {
    const first = launch().sentinel;
    await first.arm(ATTEMPT);
    await first.markLoaded();
    history = [exit(EXIT_REASON.USER_REQUESTED)];

    const next = launch();
    expect(await next.sentinel.recover()).toBeNull();
    expect(await next.quarantine.list()).toEqual([]);
    expect(file.text).toBeNull();
  });

  it('drops an unreadable sentinel quietly', async () => {
    file.text = 'Some default content';
    const next = launch();
    expect(await next.sentinel.recover()).toBeNull();
    expect(file.text).toBeNull();
    expect(await next.quarantine.list()).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('checks once per process and before a new sentinel overwrites the old one', async () => {
    await launch().sentinel.arm(ATTEMPT);
    file.read.mockClear();
    const next = launch();
    // A load starts before anything else asked for the check.
    await next.sentinel.arm({...ATTEMPT, backend: 'hexagon'});
    expect(await next.quarantine.list()).toEqual([
      expect.objectContaining({backend: 'opencl', reason: 'native-crash'}),
    ]);
    expect(parseSentinel(file.text!)?.backend).toBe('hexagon');
    expect(await next.sentinel.recover()).toMatchObject({backend: 'opencl'});
    expect(file.read).toHaveBeenCalledTimes(1);
  });

  it('does nothing on iOS', async () => {
    platform = 'ios';
    file.text = JSON.stringify(sentinel());
    const {sentinel: s, quarantine} = launch();
    expect(await s.recover()).toBeNull();
    await s.arm(ATTEMPT);
    await s.markLoaded();
    await s.disarm();
    expect(file.read).not.toHaveBeenCalled();
    expect(file.write).not.toHaveBeenCalled();
    expect(await quarantine.list()).toEqual([]);
  });

  it('never throws when the file fails', async () => {
    const {sentinel: s} = launch();
    file.write.mockRejectedValueOnce(new Error('disk full'));
    await expect(s.arm(ATTEMPT)).resolves.toBeUndefined();
    file.remove.mockRejectedValueOnce(new Error('io'));
    await expect(s.disarm()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);

    file.read.mockRejectedValueOnce(new Error('io'));
    await expect(launch().sentinel.recover()).resolves.toBeNull();
  });
});
