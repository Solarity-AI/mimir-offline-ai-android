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
  let lock: Promise<unknown> = Promise.resolve();
  const prepare = (name: string, build: (record: any) => void) => {
    const record = {
      destroyPermanently: async () => {
        mockTables[name] = mockTables[name].filter(row => row !== record);
      },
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
  return {
    database: {
      // 1 writer at a time: the next one waits for the last one.
      write: <T>(callback: () => Promise<T>) => {
        const result = lock.then(callback);
        lock = result.catch(() => {});
        return result;
      },
      batch: (records: object[]) => commit(records),
      collections: {
        get: (name: string) => ({
          prepareCreate: (build: (record: any) => void) => prepare(name, build),
          create: async (build: (record: any) => void) => {
            const record = prepare(name, build);
            await commit([record]);
            return record;
          },
          query: (clause?: {column: string; value: unknown}) => ({
            fetch: async () =>
              (mockTables[name] ?? []).filter(
                row => !clause || row[clause.column] === clause.value,
              ),
          }),
        }),
      },
    },
  };
});

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
  removeItem: jest.fn(),
}));

jest.mock('@dr.pogodin/react-native-fs', () => ({
  DocumentDirectoryPath: '/docs',
  exists: jest.fn(),
  writeFile: jest.fn(),
  unlink: jest.fn(),
}));

const FLAG = '/docs/pal-db-migration-complete.flag';
const oldPal = (name: string) => ({
  id: name,
  name,
  palType: PalType.ASSISTANT,
  systemPrompt: `You are ${name}`,
  isSystemPromptChanged: false,
  useAIPrompt: false,
});

describe('Pal migration', () => {
  let files: Record<string, string>;
  let stored: Record<string, string>;
  const names = () => (mockTables.local_pals ?? []).map(row => row.name);

  beforeEach(() => {
    for (const key of Object.keys(mockTables)) {
      delete mockTables[key];
    }
    mockFreeRows = Infinity;
    files = {};
    stored = {
      PalStore: JSON.stringify({pals: [oldPal('Coach'), oldPal('Cook')]}),
    };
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
      async (key: string) => stored[key] ?? null,
    );
    (AsyncStorage.removeItem as jest.Mock).mockImplementation(
      async (key: string) => {
        delete stored[key];
      },
    );
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('does not import the pals again when the flag file write failed', async () => {
    // Disk full: the database commit succeeds, the flag file write fails.
    (RNFS.writeFile as jest.Mock).mockRejectedValueOnce(
      new Error('ENOSPC: no space left on device'),
    );
    await palRepository.checkAndMigrateFromJSON();
    expect(names()).toEqual(['Coach', 'Cook']);
    expect(files[FLAG]).toBeUndefined();

    // Next launch: nothing is imported, and the clean-up is finished.
    await expect(palRepository.checkAndMigrateFromJSON()).resolves.toBe(false);
    expect(names()).toEqual(['Coach', 'Cook']);
    expect(files[FLAG]).toBe('true');
    expect(stored).toEqual({});
  });

  it('imports each pal once when 2 calls run at the same time', async () => {
    const results = await Promise.all([
      palRepository.checkAndMigrateFromJSON(),
      palRepository.checkAndMigrateFromJSON(),
    ]);
    expect(results).toEqual([true, false]);
    expect(names()).toEqual(['Coach', 'Cook']);
  });

  it('saves nothing when the migration stops half way, then imports each pal once', async () => {
    // Room for the first pal only: the save of the second one fails.
    mockFreeRows = 1;
    await expect(palRepository.checkAndMigrateFromJSON()).resolves.toBe(false);
    expect(mockTables).toEqual({});
    expect(files[FLAG]).toBeUndefined();

    // Next launch, with enough space.
    mockFreeRows = Infinity;
    await expect(palRepository.checkAndMigrateFromJSON()).resolves.toBe(true);
    expect(names()).toEqual(['Coach', 'Cook']);
    expect(files[FLAG]).toBe('true');
  });

  it('imports the pals again after a reset of the migration', async () => {
    const oldStore = stored.PalStore;
    await palRepository.checkAndMigrateFromJSON();
    await palRepository.resetMigration();
    expect(names()).toEqual([]);

    stored.PalStore = oldStore;
    await expect(palRepository.checkAndMigrateFromJSON()).resolves.toBe(true);
    expect(names()).toEqual(['Coach', 'Cook']);
  });
});
