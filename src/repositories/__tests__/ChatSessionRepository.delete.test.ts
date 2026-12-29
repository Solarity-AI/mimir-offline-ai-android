import {chatSessionRepository} from '../ChatSessionRepository';

jest.unmock('../ChatSessionRepository');

const mockRows = new Map<string, Row>();
const mockBatch = jest.fn();
let mockReadFailure = '';

jest.mock('@nozbe/watermelondb', () => ({
  ...jest.requireActual('../../../__mocks__/external/@nozbe/watermelondb.js'),
  Q: {
    where: (column: string, value: unknown) => ({column, value}),
    oneOf: (values: string[]) => values,
  },
}));

// Like WatermelonDB, a writer serializes calls but each batch commits separately.
jest.mock('../../database', () => ({
  database: {
    write: (run: () => Promise<void>) => run(),
    batch: (rows: Row[]) => mockBatch(rows),
    collections: {
      get(table: string) {
        const read = (
          column: 'id' | 'session_id',
          value: string | string[],
        ) => {
          if (mockReadFailure === table) throw new Error('read failed');
          const ids = Array.isArray(value) ? value : [value];
          return [...mockRows.values()].filter(
            r => r.table === table && ids.includes(r[column]),
          );
        };
        return {
          find: async (id: string) => read('id', id)[0],
          query: ({column, value}) => ({
            fetch: async () => read(column, value),
          }),
        };
      },
    },
  },
}));

class Row {
  constructor(
    readonly table: string,
    readonly id: string,
    readonly session_id: string,
  ) {}
  prepareDestroyPermanently = jest.fn(() => this);
  destroyPermanently = () => mockBatch([this]);
}

const remaining = () => [...mockRows.keys()];

beforeEach(() => {
  mockReadFailure = '';
  mockRows.clear();
  mockBatch.mockReset().mockImplementation(async (rows: Row[]) => {
    rows.forEach(r => mockRows.delete(r.id));
  });
  for (const id of ['a', 'b', 'c']) {
    for (const [table, key] of [
      ['chat_sessions', id],
      ['messages', id + '1'],
      ['messages', id + '2'],
      ['completion_settings', id + 's'],
    ]) {
      mockRows.set(key, new Row(table, key, id));
    }
  }
});

it('deletes the requested sessions and all their children in one commit', async () => {
  await chatSessionRepository.deleteSessions(['b', 'a', 'b', 'missing']);
  expect(remaining()).toEqual(['c', 'c1', 'c2', 'cs']);
  expect(mockBatch).toHaveBeenCalledTimes(1);
  expect(mockBatch.mock.calls[0][0]).toHaveLength(8);
});

it('keeps everything when a later settings read fails during single delete', async () => {
  const original = remaining();
  mockReadFailure = 'completion_settings';
  await expect(chatSessionRepository.deleteSession('a')).rejects.toThrow(
    'read failed',
  );
  expect(remaining()).toEqual(original);
  expect(mockBatch).not.toHaveBeenCalled();
  for (const row of mockRows.values())
    expect(row.prepareDestroyPermanently).not.toHaveBeenCalled();
});

it('propagates failed session reads so a caller cannot report a successful delete', async () => {
  mockReadFailure = 'chat_sessions';
  await expect(chatSessionRepository.deleteSession('a')).rejects.toThrow(
    'read failed',
  );
  await expect(
    chatSessionRepository.deleteSessions(['a', 'b']),
  ).rejects.toThrow('read failed');
  expect(mockBatch).not.toHaveBeenCalled();
});

it('does nothing for an empty selection or already missing chat', async () => {
  await chatSessionRepository.deleteSessions([]);
  await chatSessionRepository.deleteSession('missing');
  expect(mockBatch).not.toHaveBeenCalled();
});

it('keeps the entire selection if the storage commit fails', async () => {
  const original = remaining();
  mockBatch.mockRejectedValueOnce(new Error('disk full'));
  await expect(
    chatSessionRepository.deleteSessions(['a', 'b']),
  ).rejects.toThrow('disk full');
  expect(remaining()).toEqual(original);
  expect(mockBatch.mock.calls[0][0]).toHaveLength(8);
});

it('includes all messages and settings, even if an earlier chat has none', async () => {
  for (const key of ['a1', 'a2', 'as']) mockRows.delete(key);
  await chatSessionRepository.deleteSessions(['a', 'b']);
  expect(remaining()).toEqual(['c', 'c1', 'c2', 'cs']);
});
