import * as RNFS from '@dr.pogodin/react-native-fs';

import {CompletionParams} from '../../utils/completionTypes';
import {chatSessionRepository} from '../ChatSessionRepository';

// jest/setup.ts replaces the repository with a stub; test the real one.
jest.unmock('../ChatSessionRepository');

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
  let lock: Promise<unknown> = Promise.resolve();
  const prepare = (name: string, build: (record: any) => void) => {
    const record = {id: `${name}-${nextId++}`};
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
    prepareCreate: jest.fn((build: (record: any) => void) =>
      prepare(name, build),
    ),
    create: jest.fn(async (build: (record: any) => void) => {
      const record = prepare(name, build);
      await commit([record]);
      return record;
    }),
    query: jest.fn((clause?: any) => ({
      fetch: jest.fn(async () => {
        return (mockTables[name] ?? []).filter(
          row => !clause || row[clause.column] === clause.value,
        );
      }),
    })),
  });
  return {
    database: {
      // 1 writer at a time: the next one waits for the last one.
      write: jest.fn(<T>(callback: () => Promise<T>) => {
        const result = lock.then(callback);
        lock = result.catch(() => {});
        return result;
      }),
      batch: jest.fn((records: object[]) => commit(records)),
      collections: {get: jest.fn((name: string) => collection(name))},
    },
  };
});

jest.mock('@dr.pogodin/react-native-fs', () => ({
  DocumentDirectoryPath: '/docs',
  exists: jest.fn(),
  readFile: jest.fn(),
  writeFile: jest.fn(),
  unlink: jest.fn(),
}));

const OLD_CHATS = '/docs/session-metadata.json';
const OLD_SETTINGS = '/docs/global-completion-settings.json';
const FLAG = '/docs/db-migration-complete.flag';

const oldChats = [
  {
    id: 'a',
    title: 'First chat',
    date: '2026-01-01',
    messages: [
      {id: 'm1', author: {id: 'user'}, text: 'hi', type: 'text', createdAt: 1},
    ],
    completionSettings: {},
  },
  {
    id: 'b',
    title: 'Second chat',
    date: '2026-01-02',
    messages: [],
    completionSettings: {},
  },
];

describe('JSON chat migration', () => {
  let files: Record<string, string>;
  // Files that are there but cannot be read now.
  let unreadable: Set<string>;

  // What the app reads as the settings for new chats, oldest row first.
  const savedSettings = () =>
    (mockTables.global_settings ?? [])
      .filter(row => row.key === 'newChatCompletionSettings')
      .map(row => JSON.parse(row.value));

  beforeEach(() => {
    for (const key of Object.keys(mockTables)) {
      delete mockTables[key];
    }
    mockFreeRows = Infinity;
    files = {'/docs/session-metadata.json': JSON.stringify(oldChats)};
    (RNFS.exists as jest.Mock).mockImplementation(
      async (path: string) => path in files,
    );
    unreadable = new Set();
    (RNFS.readFile as jest.Mock).mockImplementation(async (path: string) => {
      if (unreadable.has(path)) {
        throw new Error('EIO: i/o error, read');
      }
      return files[path];
    });
    (RNFS.writeFile as jest.Mock).mockImplementation(
      async (path: string, data: string) => {
        files[path] = data;
      },
    );
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('imports each chat once', async () => {
    await expect(chatSessionRepository.checkAndMigrateFromJSON()).resolves.toBe(
      true,
    );
    await expect(chatSessionRepository.checkAndMigrateFromJSON()).resolves.toBe(
      false,
    );
    expect(mockTables.chat_sessions).toHaveLength(2);
  });

  it('does not import the chats again when the flag file write failed (#295)', async () => {
    // Disk full: the database commit succeeds, the flag file write fails.
    (RNFS.writeFile as jest.Mock).mockRejectedValueOnce(
      new Error('ENOSPC: no space left on device'),
    );
    await chatSessionRepository.checkAndMigrateFromJSON();
    expect(files['/docs/db-migration-complete.flag']).toBeUndefined();
    expect(mockTables.chat_sessions).toHaveLength(2);

    // Next launch.
    await expect(chatSessionRepository.checkAndMigrateFromJSON()).resolves.toBe(
      false,
    );
    expect(mockTables.chat_sessions).toHaveLength(2);
    expect(mockTables.messages).toHaveLength(1);
    // The flag file is restored, so later launches skip the database check.
    expect(files['/docs/db-migration-complete.flag']).toBe('true');
  });

  it('imports each chat once when 2 calls run at the same time (#295)', async () => {
    const results = await Promise.all([
      chatSessionRepository.checkAndMigrateFromJSON(),
      chatSessionRepository.checkAndMigrateFromJSON(),
    ]);
    expect(results).toEqual([true, false]);
    expect(mockTables.chat_sessions).toHaveLength(2);
  });

  it('saves nothing when the migration stops half way, then imports each chat once (#295)', async () => {
    // Room for the first chat only: the save of the second one fails.
    mockFreeRows = 3;
    await expect(chatSessionRepository.checkAndMigrateFromJSON()).resolves.toBe(
      false,
    );
    expect(mockTables).toEqual({});
    expect(files['/docs/db-migration-complete.flag']).toBeUndefined();

    // Next launch, with enough space.
    mockFreeRows = Infinity;
    await expect(chatSessionRepository.checkAndMigrateFromJSON()).resolves.toBe(
      true,
    );
    expect(mockTables.chat_sessions.map(row => row.title)).toEqual([
      'First chat',
      'Second chat',
    ]);
    expect(mockTables.messages).toEqual([
      expect.objectContaining({
        sessionId: mockTables.chat_sessions[0].id,
        text: 'hi',
        position: 1,
        createdAt: 1,
      }),
    ]);
    expect(mockTables.completion_settings.map(row => row.sessionId)).toEqual(
      mockTables.chat_sessions.map(row => row.id),
    );
  });

  it('imports the chats when the old settings file is broken (#295)', async () => {
    files['/docs/global-completion-settings.json'] = '{"temperature": 0.';
    await expect(chatSessionRepository.checkAndMigrateFromJSON()).resolves.toBe(
      true,
    );
    expect(mockTables.chat_sessions).toHaveLength(2);
    // Only the marker: no half-read settings.
    expect(mockTables.global_settings.map(row => row.key)).toEqual([
      'jsonMigrationComplete',
    ]);
    // It stays broken, so there is nothing to try again at the next launch.
    expect(files[FLAG]).toBe('true');
  });

  it('imports the old settings for new chats (#295)', async () => {
    files['/docs/global-completion-settings.json'] = '{"temperature": 0.25}';
    await chatSessionRepository.checkAndMigrateFromJSON();
    const saved = mockTables.global_settings.find(
      row => row.key === 'newChatCompletionSettings',
    );
    expect(JSON.parse(saved.value)).toMatchObject({temperature: 0.25});
  });

  it('imports the old settings at a later launch when they could not be read', async () => {
    files[OLD_SETTINGS] = '{"temperature": 0.25}';
    unreadable.add(OLD_SETTINGS);
    await expect(chatSessionRepository.checkAndMigrateFromJSON()).resolves.toBe(
      true,
    );
    // The chats do not wait for the settings.
    expect(mockTables.chat_sessions).toHaveLength(2);

    // 2nd launch: still not readable. A chat the user deleted stays away.
    mockTables.chat_sessions.pop();
    (RNFS.readFile as jest.Mock).mockClear();
    await expect(chatSessionRepository.checkAndMigrateFromJSON()).resolves.toBe(
      false,
    );

    // 3rd launch: readable again.
    unreadable.clear();
    await expect(chatSessionRepository.checkAndMigrateFromJSON()).resolves.toBe(
      false,
    );
    expect(savedSettings()).toEqual([
      expect.objectContaining({temperature: 0.25}),
    ]);
    expect(mockTables.chat_sessions).toHaveLength(1);
    // The old chats were read at the 1st launch only.
    expect(RNFS.readFile).not.toHaveBeenCalledWith(OLD_CHATS);
    expect(files[FLAG]).toBe('true');
  });

  it.each([
    {again: 'can be read again', stillUnreadable: []},
    {again: 'still cannot be read', stillUnreadable: [OLD_SETTINGS]},
  ])(
    'keeps newer settings of the user when the old file $again',
    async ({stillUnreadable}) => {
      files[OLD_SETTINGS] = '{"temperature": 0.25}';
      unreadable.add(OLD_SETTINGS);
      await chatSessionRepository.checkAndMigrateFromJSON();
      await chatSessionRepository.saveGlobalCompletionSettings({
        temperature: 0.9,
      } as CompletionParams);

      // Next launch.
      unreadable = new Set(stillUnreadable);
      await chatSessionRepository.checkAndMigrateFromJSON();
      expect(savedSettings()).toEqual([
        expect.objectContaining({temperature: 0.9}),
      ]);
      expect(mockTables.chat_sessions).toHaveLength(2);
      // The old settings are not needed any more, so no launch tries again.
      expect(files[FLAG]).toBe('true');
    },
  );

  it('keeps the settings the user saved before the chats could be read', async () => {
    files[OLD_SETTINGS] = '{"temperature": 0.25}';
    unreadable.add(OLD_CHATS);
    await expect(chatSessionRepository.checkAndMigrateFromJSON()).resolves.toBe(
      false,
    );
    await chatSessionRepository.saveGlobalCompletionSettings({
      temperature: 0.9,
    } as CompletionParams);

    // Next launch.
    unreadable.clear();
    await expect(chatSessionRepository.checkAndMigrateFromJSON()).resolves.toBe(
      true,
    );
    expect(mockTables.chat_sessions).toHaveLength(2);
    expect(savedSettings()).toEqual([
      expect.objectContaining({temperature: 0.9}),
    ]);
  });
});
