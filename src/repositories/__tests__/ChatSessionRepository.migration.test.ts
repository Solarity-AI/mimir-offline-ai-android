import * as RNFS from '@dr.pogodin/react-native-fs';

import {chatSessionRepository} from '../ChatSessionRepository';

// jest/setup.ts replaces the repository with a stub; test the real one.
jest.unmock('../ChatSessionRepository');

// An in-memory database: rows per collection, a `key` filter for queries and a
// write that only keeps its rows when the callback succeeds.
const mockTables: Record<string, any[]> = {};

// The shared watermelondb mock's `Q.where` returns {}: keep the filter value.
jest.mock('@nozbe/watermelondb', () => ({
  ...jest.requireActual('../../../__mocks__/external/@nozbe/watermelondb.js'),
  Q: {where: (column: string, value: unknown) => ({column, value})},
}));

jest.mock('../../database', () => {
  const collection = (name: string) => ({
    create: jest.fn(async (build: (record: any) => void) => {
      const record: any = {id: `${name}-${(mockTables[name] ?? []).length}`};
      build(record);
      (mockTables[name] ??= []).push(record);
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
      write: jest.fn(async (callback: () => Promise<void>) => {
        const before = JSON.stringify(mockTables);
        try {
          await callback();
        } catch (error) {
          const saved = JSON.parse(before);
          for (const key of Object.keys(mockTables)) {
            delete mockTables[key];
          }
          Object.assign(mockTables, saved);
          throw error;
        }
      }),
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

  beforeEach(() => {
    for (const key of Object.keys(mockTables)) {
      delete mockTables[key];
    }
    files = {'/docs/session-metadata.json': JSON.stringify(oldChats)};
    (RNFS.exists as jest.Mock).mockImplementation(
      async (path: string) => path in files,
    );
    (RNFS.readFile as jest.Mock).mockImplementation(
      async (path: string) => files[path],
    );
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
});
