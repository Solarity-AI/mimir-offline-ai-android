import {
  KeyValueStorage,
  Quarantine,
  QUARANTINE_STORAGE_KEY,
  QUARANTINE_TTL_MS,
} from '../quarantine';
import {QuarantineEntry} from '../types';

class MemoryStorage implements KeyValueStorage {
  data = new Map<string, string>();
  getItem = jest.fn(async (key: string) => this.data.get(key) ?? null);
  setItem = jest.fn(async (key: string, value: string) => {
    this.data.set(key, value);
  });
  removeItem = jest.fn(async (key: string) => {
    this.data.delete(key);
  });
}

const DAY = 24 * 60 * 60 * 1000;

const entry = (over: Partial<QuarantineEntry> = {}): QuarantineEntry => ({
  fingerprint: 'brand/device:15/BUILD|llama.rn:1',
  modelSha256: 'a'.repeat(64),
  backend: 'hexagon',
  nGpuLayers: 99,
  reason: 'init-error',
  at: 1_000_000,
  ...over,
});

describe('Quarantine', () => {
  let storage: MemoryStorage;
  let clock: number;
  const make = (over: {maxEntries?: number} = {}) =>
    new Quarantine({storage, now: () => clock, ...over});

  beforeEach(() => {
    storage = new MemoryStorage();
    clock = 1_000_000;
  });

  it('persists entries so a fresh instance (next app start) reads them back', async () => {
    await make().record(entry());
    const reloaded = make();
    expect(await reloaded.list()).toEqual([entry()]);
    expect(
      await reloaded.backendsFor(entry().fingerprint, entry().modelSha256),
    ).toEqual(new Set(['hexagon']));
  });

  it('reads a native-crash entry back on the next app start', async () => {
    await make().record(entry({backend: 'opencl', reason: 'native-crash'}));
    expect(await make().list()).toEqual([
      entry({backend: 'opencl', reason: 'native-crash'}),
    ]);
  });

  it('scopes entries to the same fingerprint and model', async () => {
    const q = make();
    await q.record(entry(), entry({backend: 'opencl', modelSha256: 'b'}));
    expect(
      await q.backendsFor(entry().fingerprint, entry().modelSha256),
    ).toEqual(new Set(['hexagon']));
    expect(await q.backendsFor(entry().fingerprint, 'b')).toEqual(
      new Set(['opencl']),
    );
    expect(await q.backendsFor('other-build', entry().modelSha256)).toEqual(
      new Set(),
    );
    expect(await q.backendsFor(entry().fingerprint, 'unknown-model')).toEqual(
      new Set(),
    );
  });

  it('expires entries after the TTL, also on a fresh instance', async () => {
    await make().record(entry());
    clock = entry().at + QUARANTINE_TTL_MS - 1;
    expect(await make().list()).toHaveLength(1);
    clock = entry().at + QUARANTINE_TTL_MS;
    const later = make();
    expect(await later.list()).toEqual([]);
    expect(
      await later.backendsFor(entry().fingerprint, entry().modelSha256),
    ).toEqual(new Set());
  });

  it('expires an entry held in memory as the clock moves on', async () => {
    const q = make();
    await q.record(entry());
    clock += 31 * DAY;
    expect(await q.list()).toEqual([]);
  });

  it('replaces an older entry for the same slot instead of duplicating it', async () => {
    const q = make();
    await q.record(entry({nGpuLayers: 10}));
    await q.record(entry({nGpuLayers: 20, at: 2_000_000}));
    expect(await make().list()).toEqual([
      entry({nGpuLayers: 20, at: 2_000_000}),
    ]);
  });

  it('keeps only the newest entries past the cap', async () => {
    const q = make({maxEntries: 2});
    await q.record(entry({modelSha256: '1'}));
    await q.record(entry({modelSha256: '2'}));
    await q.record(entry({modelSha256: '3'}));
    expect((await make().list()).map(e => e.modelSha256)).toEqual(['2', '3']);
  });

  it('writes nothing for an empty record call', async () => {
    await make().record();
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it('reads the list from storage only once per instance', async () => {
    const q = make();
    await q.list();
    await q.backendsFor('x', 'y');
    expect(storage.getItem).toHaveBeenCalledTimes(1);
  });

  it('starts clean on corrupt JSON instead of blocking a load', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    storage.data.set(QUARANTINE_STORAGE_KEY, '{not json');
    expect(await make().list()).toEqual([]);
    warn.mockRestore();
  });

  it('drops malformed or unknown entries', async () => {
    storage.data.set(
      QUARANTINE_STORAGE_KEY,
      JSON.stringify([
        entry(),
        {...entry(), backend: 'metal'},
        {...entry(), reason: 'other'},
        {...entry(), at: 'yesterday'},
        null,
        'x',
      ]),
    );
    expect(await make().list()).toEqual([entry()]);
  });

  it('treats a non-array record as empty', async () => {
    storage.data.set(QUARANTINE_STORAGE_KEY, JSON.stringify({a: 1}));
    expect(await make().list()).toEqual([]);
  });

  it('keeps entries in memory when the write fails', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    storage.setItem.mockRejectedValueOnce(new Error('disk full'));
    const q = make();
    await q.record(entry());
    expect(await q.list()).toEqual([entry()]);
    warn.mockRestore();
  });

  it('clears memory and storage', async () => {
    const q = make();
    await q.record(entry());
    await q.clear();
    expect(await q.list()).toEqual([]);
    expect(storage.data.has(QUARANTINE_STORAGE_KEY)).toBe(false);
    expect(await make().list()).toEqual([]);
  });

  it('survives a failing clear', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    storage.removeItem.mockRejectedValueOnce(new Error('io'));
    const q = make();
    await q.record(entry());
    await q.clear();
    expect(await q.list()).toEqual([]);
    warn.mockRestore();
  });

  it('preserves both entries and reads storage once on concurrent record() calls', async () => {
    storage.getItem.mockImplementation(async (key: string) => {
      await new Promise(resolve => setImmediate(resolve));
      return storage.data.get(key) ?? null;
    });
    const q = make();

    await Promise.all([
      q.record(entry({backend: 'hexagon'})),
      q.record(entry({backend: 'opencl'})),
    ]);

    expect(storage.getItem).toHaveBeenCalledTimes(1);
    expect((await q.list()).map(e => e.backend).sort()).toEqual([
      'hexagon',
      'opencl',
    ]);
    expect((await make().list()).map(e => e.backend).sort()).toEqual([
      'hexagon',
      'opencl',
    ]);
  });
});
