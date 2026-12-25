import fs from 'fs';
import path from 'path';
import ts from 'typescript';

import {chatSessionStore, defaultCompletionSettings} from '../ChatSessionStore';
import {chatSessionRepository} from '../../repositories/ChatSessionRepository';
import type {SessionMetaData} from '../ChatSessionStore';
import type {MessageType} from '../../utils/types';

const repository = {
  list: jest.spyOn(chatSessionRepository, 'getAllSessions'),
  settings: jest.spyOn(chatSessionRepository, 'getSessionMetadataWithSettings'),
  chat: jest.spyOn(chatSessionRepository, 'getSessionById'),
  create: jest.spyOn(chatSessionRepository, 'createSession'),
  remove: jest.spyOn(chatSessionRepository, 'deleteMessage'),
} as unknown as Record<string, jest.Mock>;

const message = (id: string): MessageType.Text => ({
  id,
  type: 'text',
  text: `text of ${id}`,
  author: {id: 'user'},
  createdAt: 1,
});
const row = (id: string) => ({toMessageObject: () => message(id)});
const saved = (id: string, more: Partial<SessionMetaData> = {}) => ({
  id,
  title: id,
  date: '2026-01-01',
  messages: [] as MessageType.Any[],
  completionSettings: defaultCompletionSettings,
  settingsSource: 'pal' as const,
  messagesLoaded: false,
  ...more,
});
const broken = new Error('disk I/O error');

beforeEach(() => {
  Object.values(repository).forEach(mock => mock.mockReset());
  jest.spyOn(console, 'error').mockImplementation(() => {});
  chatSessionStore.sessions = [];
  chatSessionStore.activeSessionId = null;
  chatSessionStore.sessionListError = false;
  chatSessionStore.migrationComplete = true;
});

describe('opening a chat', () => {
  it.each([
    ['the read fails', () => repository.chat.mockRejectedValueOnce(broken)],
    [
      'its record is missing',
      () => repository.chat.mockResolvedValueOnce(null),
    ],
  ])('says so when %s, and a 2nd try shows the messages', async (_, fail) => {
    chatSessionStore.sessions = [saved('a')];
    fail();
    await chatSessionStore.setActiveSession('a');
    expect(chatSessionStore.activeSessionId).toBe('a');
    expect(chatSessionStore.currentSessionUnreadable).toBe(true);

    repository.chat.mockResolvedValueOnce({messages: [row('m')]});
    await chatSessionStore.setActiveSession('a');
    expect(chatSessionStore.currentSessionUnreadable).toBe(false);
    expect(chatSessionStore.currentSessionMessages).toEqual([message('m')]);
  });
  it('keeps readable neighbors even if a record conversion throws', async () => {
    chatSessionStore.sessions = [saved('a')];
    repository.chat.mockResolvedValueOnce({
      messages: [
        row('newer'),
        {
          id: 'bad',
          toMessageObject: () => {
            throw broken;
          },
        },
        row('older'),
      ],
    });
    await chatSessionStore.setActiveSession('a');
    expect(chatSessionStore.currentSessionUnreadable).toBe(false);
    expect(chatSessionStore.currentSessionMessages).toMatchObject([
      message('newer'),
      {id: 'bad', metadata: {damaged: true}},
      message('older'),
    ]);
    expect(repository.remove).not.toHaveBeenCalled();
  });

  it('can open a chat across a concurrent history refresh', async () => {
    chatSessionStore.sessions = [saved('a')];
    let release!: () => void;
    repository.chat.mockReturnValueOnce(
      new Promise(resolve => {
        release = () => resolve({messages: [row('m')]});
      }),
    );
    const opening = chatSessionStore.setActiveSession('a');
    repository.list.mockResolvedValueOnce([saved('a')]);
    repository.settings.mockResolvedValueOnce({});
    await chatSessionStore.loadSessionList();
    release();
    await opening;
    expect(chatSessionStore.activeSessionId).toBe('a');
    expect(chatSessionStore.currentSessionMessages).toEqual([message('m')]);
  });

  it('ignores a stale failure after a successful retry of the same chat', async () => {
    chatSessionStore.sessions = [saved('a')];
    let reject!: (error: Error) => void;
    repository.chat.mockReturnValueOnce(
      new Promise((_, fail) => {
        reject = fail;
      }),
    );
    const opening = chatSessionStore.setActiveSession('a');
    repository.chat.mockResolvedValueOnce({messages: [row('m')]});
    await chatSessionStore.setActiveSession('a');
    reject(broken);
    await opening;
    expect(chatSessionStore.currentSessionUnreadable).toBe(false);
    expect(chatSessionStore.currentSessionMessages).toEqual([message('m')]);
  });
});

describe('reading the history', () => {
  it.each([
    ['the list', () => repository.list.mockRejectedValueOnce(broken)],
    [
      'a chat of the list',
      () => {
        repository.list.mockResolvedValueOnce([saved('a')]);
        repository.settings.mockRejectedValueOnce(broken);
      },
    ],
  ])('reports a failed read of %s until a retry works', async (_, fail) => {
    fail();
    await chatSessionStore.loadSessionList();
    expect(chatSessionStore.sessionListError).toBe(true);

    repository.list.mockResolvedValueOnce([saved('a')]);
    repository.settings.mockResolvedValueOnce({});
    await chatSessionStore.retrySessionList();
    expect(chatSessionStore.sessionListError).toBe(false);
    expect(chatSessionStore.sessions.map(s => s.id)).toEqual(['a']);
  });

  it('reports a failed import of old chats and tries it again', async () => {
    const needed = jest
      .spyOn(chatSessionStore as any, 'isMigrationNeeded')
      .mockResolvedValue(true);
    const migrate = jest
      .spyOn(chatSessionRepository, 'checkAndMigrateFromJSON')
      .mockRejectedValueOnce(broken)
      .mockResolvedValueOnce(true);
    try {
      await chatSessionStore.initialize();
      expect(chatSessionStore.sessionListError).toBe(true);

      repository.list.mockResolvedValueOnce([saved('old')]);
      repository.settings.mockResolvedValueOnce({});
      await chatSessionStore.retrySessionList();
      expect(migrate).toHaveBeenCalledTimes(2);
      expect(chatSessionStore.sessionListError).toBe(false);
      expect(chatSessionStore.sessions.map(s => s.id)).toEqual(['old']);
    } finally {
      needed.mockRestore();
      migrate.mockRestore();
    }
  });

  it('keeps accessible history when another chat has unreadable settings', async () => {
    repository.list.mockResolvedValueOnce([saved('a'), saved('b')]);
    repository.settings.mockRejectedValueOnce(broken).mockResolvedValueOnce({});
    await chatSessionStore.loadSessionList();
    expect(chatSessionStore.sessions.map(s => s.id)).toContain('b');
    expect(chatSessionStore.sessionListError).toBe(true);
  });
  it('does not hide a successful history retry behind an older error', async () => {
    let reject!: (error: Error) => void;
    repository.list.mockReturnValueOnce(
      new Promise((_, fail) => {
        reject = fail;
      }),
    );
    const reading = chatSessionStore.loadSessionList();
    repository.list.mockResolvedValueOnce([saved('a')]);
    repository.settings.mockResolvedValueOnce({});
    await chatSessionStore.retrySessionList();
    reject(broken);
    await reading;
    expect(chatSessionStore.sessions.map(s => s.id)).toEqual(['a']);
    expect(chatSessionStore.sessionListError).toBe(false);
  });

  it('lists a chat whose settings are missing', async () => {
    repository.list.mockResolvedValueOnce([saved('a')]);
    repository.settings.mockResolvedValueOnce(null);
    await chatSessionStore.loadSessionList();
    expect(chatSessionStore.sessions.map(s => s.id)).toEqual(['a']);
  });

  it('keeps opened, new and deleted chats right while the list is read', async () => {
    chatSessionStore.sessions = [
      saved('open', {messages: [message('m')], messagesLoaded: true}),
      saved('unread', {messagesError: true}),
      saved('gone'),
    ];
    repository.list.mockResolvedValueOnce([
      saved('open'),
      saved('unread'),
      saved('gone'),
    ]);
    repository.settings.mockResolvedValue({});
    const reading = chatSessionStore.loadSessionList();
    chatSessionStore.sessions = [
      ...chatSessionStore.sessions.filter(s => s.id !== 'gone'),
      saved('new'),
    ];
    await reading;
    expect(chatSessionStore.sessions.map(s => s.id)).toEqual([
      'open',
      'unread',
      'new',
    ]);
    expect(chatSessionStore.sessions[0].messages).toEqual([message('m')]);
    expect(chatSessionStore.sessions[1].messagesError).toBe(true);
  });
});

describe('duplicating a chat that was not opened yet', () => {
  it('copies its saved messages', async () => {
    chatSessionStore.sessions = [saved('a')];
    repository.create.mockResolvedValueOnce({id: 'copy', date: '2026-01-02'});
    repository.chat.mockResolvedValue({messages: [row('m')]});
    await chatSessionStore.duplicateSession('a');
    expect(repository.create.mock.calls[0][1]).toEqual([message('m')]);
  });

  it('makes no empty copy when they cannot be read', async () => {
    chatSessionStore.sessions = [saved('a')];
    repository.chat.mockRejectedValueOnce(broken);
    await expect(chatSessionStore.duplicateSession('a')).rejects.toThrow();
    expect(repository.create).not.toHaveBeenCalled();
  });
});

it('lists a new chat that was saved but cannot be read back', async () => {
  repository.create.mockResolvedValueOnce({id: 'new', date: '2026-01-02'});
  repository.chat.mockRejectedValueOnce(broken);
  await chatSessionStore.createNewSession('New', [message('m')]);
  expect(chatSessionStore.activeSessionId).toBe('new');
  expect(chatSessionStore.currentSessionUnreadable).toBe(true);
});

it('keeps the older messages without reading the chat again after a removal', async () => {
  chatSessionStore.sessions = [
    saved('a', {
      messages: [message('newest'), message('question'), message('oldest')],
      messagesLoaded: true,
    }),
  ];
  chatSessionStore.activeSessionId = 'a';
  repository.chat.mockResolvedValue(null);
  await chatSessionStore.removeMessagesFromId('question', true);
  expect(chatSessionStore.currentSessionMessages).toEqual([message('oldest')]);
});

/**
 * Guard: a `catch` around a read of saved chats must do more than log, or the
 * screen shows an empty chat or history again.
 */
function readsThatAreOnlyLogged(source: string): string[] {
  const file = ts.createSourceFile(
    'store.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const isLog = (statement: ts.Statement) =>
    /^console\.\w+\(/.test(statement.getText(file));
  const found: string[] = [];
  const visit = (node: ts.Node, handler?: ts.CatchClause) => {
    if (ts.isTryStatement(node)) {
      visit(node.tryBlock, node.catchClause ?? handler);
      node.catchClause && visit(node.catchClause.block, handler);
      node.finallyBlock && visit(node.finallyBlock, handler);
      return;
    }
    if (
      ts.isCallExpression(node) &&
      /^chatSessionRepository\s*\.get\w*Session/.test(
        node.expression.getText(file),
      ) &&
      handler?.block.statements.every(isLog)
    ) {
      found.push(node.expression.getText(file));
    }
    ts.forEachChild(node, child => visit(child, handler));
  };
  visit(file);
  return found;
}

describe('guard: a failed read of saved chats is never only logged', () => {
  it('finds a catch that only logs', () => {
    const source = (handler: string) => `async function f() {
      try { await chatSessionRepository.getSessionById(id); }
      catch (error) { ${handler} }
    }`;
    expect(readsThatAreOnlyLogged(source('console.error(error);'))).toEqual([
      'chatSessionRepository.getSessionById',
    ]);
    expect(readsThatAreOnlyLogged(source(''))).toHaveLength(1);
    expect(
      readsThatAreOnlyLogged(source('console.error(error); failed = true;')),
    ).toEqual([]);
  });

  it('finds none in the store', () => {
    const store = fs.readFileSync(
      path.join(__dirname, '../ChatSessionStore.ts'),
      'utf8',
    );
    expect(store).toContain('chatSessionRepository.getSessionById');
    expect(readsThatAreOnlyLogged(store)).toEqual([]);
  });
});
