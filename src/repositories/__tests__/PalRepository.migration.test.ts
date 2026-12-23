import * as RNFS from '@dr.pogodin/react-native-fs';
import AsyncStorage from '@react-native-async-storage/async-storage';

import {PalType} from '../../utils/pal-migration';
import {palRepository} from '../PalRepository';

// An in-memory database that saves like WatermelonDB: `write` is only a lock
// and rolls nothing back, each `create` commits on its own, and `batch` saves
// all of its prepared rows or none.
const mockTables: Record<string, any[]> = {};
// How many more rows fit: the commit that needs more fails, like a full disk.
let mockFreeRows = Infinity;

// The shared watermelondb mock's `Q.where` returns {}: keep the filter value.
jest.mock('@nozbe/watermelondb', () => ({
  ...jest.requireActual('../../../__mocks__/external/@nozbe/watermelondb.js'),
  Q: {where: (column: string, value: unknown) => ({column, value})},
}));

jest.mock('../../database', () => {
  const tableOf = new WeakMap<object, string>();
  let nextId = 0;
  const prepare = (name: string, build: (record: any) => void) => {
    const record: any = {id: `${name}-${nextId++}`};
    record.destroyPermanently = async () => {
      mockTables[name] = mockTables[name].filter(row => row !== record);
    };
    tableOf.set(record, name);
    build(record);
    return record;
  };
  const commit = async (records: object[]) => {
    if (records.length > mockFreeRows) {
      throw new Error('database or disk is full');
    }
    mockFreeRows -= records.length;
    for (const record of records) {
      (mockTables[tableOf.get(record)!] ??= []).push(record);
    }
  };
  const collection = (name: string) => ({
    prepareCreate: (build: (record: any) => void) => prepare(name, build),
    create: async (build: (record: any) => void) => {
      const record = prepare(name, build);
      await commit([record]);
      return record;
    },
    query: (clause?: any) => ({
      fetch: async () =>
        (mockTables[name] ?? []).filter(
          row => !clause || row[clause.column] === clause.value,
        ),
    }),
  });
  return {
    database: {
      write: (callback: () => Promise<void>) => callback(),
      batch: (records: object[]) => commit(records),
      collections: {get: (name: string) => collection(name)},
    },
  };
});

jest.mock('@dr.pogodin/react-native-fs', () => ({
  DocumentDirectoryPath: '/docs',
  exists: jest.fn(),
  writeFile: jest.fn(),
  unlink: jest.fn(),
}));

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
  removeItem: jest.fn(),
}));

const FLAG = '/docs/pal-db-migration-complete.flag';

const oldPal = (id: string, name: string) => ({
  id,
  name,
  palType: PalType.ASSISTANT,
  systemPrompt: `I am ${name}`,
  isSystemPromptChanged: false,
  useAIPrompt: false,
});

const oldStore = JSON.stringify({
  pals: [oldPal('a', 'First pal'), oldPal('b', 'Second pal')],
});

const palNames = () => (mockTables.local_pals ?? []).map(row => row.name);

describe('old pal migration', () => {
  let files: Record<string, string>;
  let storage: Record<string, string>;

  beforeEach(() => {
    for (const key of Object.keys(mockTables)) {
      delete mockTables[key];
    }
    mockFreeRows = Infinity;
    files = {};
    storage = {PalStore: oldStore};
    (RNFS.exists as jest.Mock).mockImplementation(
      async (path: string) => path in files,
    );
    (RNFS.writeFile as jest.Mock).mockImplementation(
      async (path: string, data: string) => {
        files[path] = data;
      },
    );
    (RNFS.unlink as jest.Mock).mockImplementation(async (path: string) => {
      delete files[path];
    });
    (AsyncStorage.getItem as jest.Mock).mockImplementation(
      async (key: string) => storage[key] ?? null,
    );
    (AsyncStorage.removeItem as jest.Mock).mockImplementation(
      async (key: string) => {
        delete storage[key];
      },
    );
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('imports each pal once', async () => {
    await expect(palRepository.checkAndMigrateFromJSON()).resolves.toBe(true);
    await expect(palRepository.checkAndMigrateFromJSON()).resolves.toBe(false);
    expect(palNames()).toEqual(['First pal', 'Second pal']);
  });

  it('does not import the pals again when the flag file write failed (#376)', async () => {
    // Disk full: the database commit succeeds, the flag file write fails.
    (RNFS.writeFile as jest.Mock).mockRejectedValueOnce(
      new Error('ENOSPC: no space left on device'),
    );
    await palRepository.checkAndMigrateFromJSON();
    expect(files[FLAG]).toBeUndefined();
    expect(palNames()).toEqual(['First pal', 'Second pal']);

    // Next launch.
    await expect(palRepository.checkAndMigrateFromJSON()).resolves.toBe(false);
    expect(palNames()).toEqual(['First pal', 'Second pal']);
    // The clean-up the first launch missed is done now.
    expect(files[FLAG]).toBe('true');
    expect(storage.PalStore).toBeUndefined();
  });

  it('saves nothing when the import stops half way, then imports each pal once (#376)', async () => {
    // Room for the first pal only.
    mockFreeRows = 1;
    await expect(palRepository.checkAndMigrateFromJSON()).resolves.toBe(false);
    expect(mockTables).toEqual({});
    expect(files[FLAG]).toBeUndefined();
    expect(storage.PalStore).toBe(oldStore);

    // Next launch, with enough space.
    mockFreeRows = Infinity;
    await expect(palRepository.checkAndMigrateFromJSON()).resolves.toBe(true);
    expect(palNames()).toEqual(['First pal', 'Second pal']);
  });

  it('imports again after a reset of the migration (#376)', async () => {
    await palRepository.checkAndMigrateFromJSON();
    await palRepository.resetMigration();
    expect(palNames()).toEqual([]);

    storage.PalStore = oldStore;
    await expect(palRepository.checkAndMigrateFromJSON()).resolves.toBe(true);
    expect(palNames()).toEqual(['First pal', 'Second pal']);
  });
});
