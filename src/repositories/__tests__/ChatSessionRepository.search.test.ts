import {searchTerm} from '../../utils/excerpt';
import type {MessageType} from '../../utils/types';

// Real WatermelonDB on its in-memory database: see DocumentRepository.test.ts.
jest.mock('@nozbe/watermelondb', () => ({
  ...jest.requireActual('../../../node_modules/@nozbe/./watermelondb'),
  ...jest.requireActual(
    '../../../node_modules/@nozbe/./watermelondb/decorators',
  ),
}));
jest.mock('../../database', () =>
  jest.requireActual('../../../jest/realChatDatabase'),
);

const {chatSessionRepository} = jest.requireActual('../ChatSessionRepository');
const {database} = jest.requireMock('../../database');

const question = (text: string) =>
  ({
    id: text,
    type: 'text',
    author: {id: 'user'},
    text,
    createdAt: 1,
  }) as MessageType.Text;
const answer = (steps: MessageType.AssistantTurn['steps']) =>
  ({
    id: 'answer',
    type: 'assistant_turn',
    author: {id: 'assistant'},
    steps,
    createdAt: 2,
  }) as MessageType.AssistantTurn;

/** Newest message first, as the store holds them. */
const createChat = async (...messages: MessageType.Any[]): Promise<string> =>
  (await chatSessionRepository.createSession('Chat', messages)).id;
const find = async (ids: string[], words: string) =>
  Object.fromEntries(
    await chatSessionRepository.findInMessages(ids, searchTerm(words)),
  );

describe('findInMessages', () => {
  beforeEach(() => database.write(() => database.unsafeResetDatabase()));

  it('finds questions and answers, only in the given chats', async () => {
    const asked = await createChat(question('Which FERNS like shade?'));
    const answered = await createChat(
      answer([{content: 'Try "ferns"\nor moss.'}]),
      question('What grows here?'),
    );
    const other = await createChat(question('More ferns'));
    await createChat(question('Tides'));

    expect(await find([asked, answered], 'ferns')).toEqual({
      [asked]: 'Which FERNS like shade?',
      [answered]: 'Try "ferns" or moss.',
    });
    expect(await find([asked, answered, other], 'nothing')).toEqual({});
  });

  it('shows the newest matching message', async () => {
    const chat = await createChat(question('new fern'), question('old fern'));
    expect(await find([chat], 'fern')).toEqual({[chat]: 'new fern'});
  });

  it('finds only what the chat shows as text, not its thinking or JSON', async () => {
    const chat = await createChat(
      answer([{content: 'Done', reasoningContent: 'hidden ferns'}]),
    );
    expect(await find([chat], 'ferns')).toEqual({});
    expect(await find([chat], 'reasoningContent')).toEqual({});
  });
});
