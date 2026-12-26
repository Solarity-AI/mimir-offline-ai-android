import {LlamaContext} from 'llama.rn';
import {renderHook, act, waitFor} from '@testing-library/react-native';
import {when} from 'mobx';

import {textMessage} from '../../../jest/fixtures';
import {sessionFixtures} from '../../../jest/fixtures/chatSessions';
import {
  mockDefaultCompletionParams,
  mockLlamaContextParams,
  modelsList,
} from '../../../jest/fixtures/models';

import {useChatSession} from '../useChatSession';
import {SUMMARY_INSTRUCTION} from '../../services/context/summary';
import {assistant, user} from '../../utils/chat';
import {MessageType, ModelOrigin} from '../../utils/types';

import {
  asrStore,
  chatSessionStore,
  modelStore,
  palStore,
  serverStore,
} from '../../store';

// Rows of `turns` user/assistant exchanges, newest first as the store keeps
// them. Each message is about 100 estimated tokens.
const chatRows = (turns: number): MessageType.Any[] =>
  Array.from({length: turns}, (_, i) => [
    {
      id: `u${i}`,
      author: user,
      createdAt: i,
      type: 'text',
      text: `question ${i} ${'ab '.repeat(100)}`,
    },
    {
      id: `a${i}`,
      author: assistant,
      createdAt: i,
      type: 'text',
      text: `answer ${i} ${'ab '.repeat(100)}`,
    },
  ])
    .flat()
    .reverse() as MessageType.Any[];

jest.mock('../../config/features', () => ({EXTENDED_UI: true}));

let rows: MessageType.Any[] = [];
let calls: any[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  calls = [];
  palStore.pals = [] as any;
  chatSessionStore.sessions = sessionFixtures as any;
  chatSessionStore.activeSessionId = 'session-1';
  (
    chatSessionStore.getCurrentCompletionSettings as jest.Mock
  ).mockResolvedValue({...mockDefaultCompletionParams});
  jest
    .spyOn(chatSessionStore, 'currentSessionMessages', 'get')
    .mockImplementation(() => rows);
  modelStore.models = modelsList as any;
  modelStore.activeModelId = modelsList[0].id; // local, 2B parameters
  modelStore.activeContextSettings = {n_ctx: 2048} as any;
  modelStore.context = new LlamaContext(mockLlamaContextParams);
  modelStore.context.completion = jest.fn().mockImplementation(params => {
    calls.push(params);
    const isSummary = params.messages[0]?.content === SUMMARY_INSTRUCTION;
    const reply = isSummary ? 'The user asked numbered questions.' : 'ok';
    return Promise.resolve({text: reply, content: reply, timings: {}});
  });
  modelStore.engine = {
    completion: jest.fn((params, onData) =>
      modelStore.context!.completion(params, onData),
    ),
    stopCompletion: jest.fn(async () => {}),
  } as any;
  serverStore.remoteReasoning = {};
});

afterEach(() => {
  modelStore.activeContextSettings = undefined;
});

jest
  .spyOn(require('../../utils/chat'), 'applyChatTemplate')
  .mockImplementation(async () => 'mocked prompt');

const send = async () => {
  const {result} = renderHook(() =>
    useChatSession({current: null}, textMessage.author, {id: assistant.id}),
  );
  await act(async () => {
    await result.current.handleSendPress(textMessage);
  });
  return result;
};

const replyCall = () =>
  calls.find(params => params.messages[0]?.content !== SUMMARY_INSTRUCTION);
const summaryCalls = () =>
  calls.filter(params => params.messages[0]?.content === SUMMARY_INSTRUCTION);

describe('useChatSession context policy', () => {
  it('sends a short chat whole, with no summary', async () => {
    rows = chatRows(2);
    await send();
    expect(summaryCalls()).toHaveLength(0);
    const sent = replyCall().messages;
    // 4 history messages and the new one (no system prompt on this model).
    expect(sent.filter((m: any) => m.role !== 'system')).toHaveLength(5);
    expect(JSON.stringify(sent)).not.toContain('Summary of the earlier');
  });

  it('summarizes old turns of a long chat before the reply', async () => {
    rows = chatRows(12); // ~2400 tokens in a 2048 window
    await send();
    expect(summaryCalls()).toHaveLength(1);
    expect(summaryCalls()[0].n_predict).toBe(256);
    const sent = replyCall().messages;
    // The summary rides in the one leading system message.
    expect(sent.filter((m: any) => m.role === 'system')).toHaveLength(1);
    expect(sent[0].role).toBe('system');
    expect(sent[0].content).toContain('The user asked numbered questions.');
    // Old turns are gone, the newest ones and the new message stay.
    const text = JSON.stringify(sent);
    expect(text).not.toContain('question 0 ');
    expect(text).toContain('answer 11 ');
    expect(sent[sent.length - 1].content).toBe(textMessage.text);
    expect(sent[1].role).toBe('user');
  });

  it.each([true, false])(
    'formats the summary like the reply (jinja %s)',
    async jinja => {
      (
        chatSessionStore.getCurrentCompletionSettings as jest.Mock
      ).mockResolvedValue({...mockDefaultCompletionParams, jinja});
      rows = chatRows(12);
      await send();
      expect(replyCall().jinja).toBe(jinja);
      expect(summaryCalls()[0].jinja).toBe(jinja);
    },
  );

  it('reuses the summary on the next send from the same hook', async () => {
    rows = chatRows(12);
    const hook = await send();
    rows = chatRows(13);
    calls = [];
    await act(async () => {
      await hook.current.handleSendPress(textMessage);
    });
    expect(summaryCalls()).toHaveLength(0);
    expect(replyCall().messages[0].content).toContain(
      'The user asked numbered questions.',
    );
  });

  it('scales the thinking budget to the room left, under the 4096 cap', async () => {
    rows = chatRows(2);
    await send();
    const budget = replyCall().thinking_budget_tokens;
    expect(budget).toBeLessThan(1024);
    expect(budget).toBeGreaterThan(0);
  });

  it('leaves a remote model alone', async () => {
    const remote = {
      ...(modelsList as any)[0],
      id: 'remote-1',
      origin: ModelOrigin.REMOTE,
    };
    modelStore.models = [remote] as any;
    modelStore.activeModelId = remote.id;
    rows = chatRows(12);
    await send();
    expect(summaryCalls()).toHaveLength(0);
    expect(
      replyCall().messages.filter((m: any) => m.role !== 'system'),
    ).toHaveLength(25);
  });

  it('sends the full history when the window is unknown', async () => {
    modelStore.activeContextSettings = undefined;
    rows = chatRows(12);
    await send();
    expect(summaryCalls()).toHaveLength(0);
    expect(
      replyCall().messages.filter((m: any) => m.role !== 'system'),
    ).toHaveLength(25);
  });
});

describe('offline conversation', () => {
  it.each([5, 50, 200])(
    'fits %i turns without running a summary before the answer',
    async turns => {
      rows = chatRows(turns);
      const oldest = rows[rows.length - 1];
      oldest.metadata = {
        rollingSummary: {throughId: 'a0', text: 'The orchard grows mangoes.'},
      };
      const {result} = renderHook(() =>
        useChatSession({current: null}, user, assistant),
      );
      await act(async () => {
        await result.current.handleSendPress(textMessage, {
          localChatOnly: true,
        });
      });
      expect(calls[0]).toBe(replyCall());
      const sent = JSON.stringify(replyCall().messages);
      expect(sent).toContain('The orchard grows mangoes.');
      expect(sent).toContain(`answer ${turns - 1} `);
      expect(sent).not.toContain('answer 0 ');
      expect(rows).toHaveLength(2 * turns);
      expect(replyCall().messages.length).toBeLessThanOrEqual(16);
    },
  );
});

it('checkpoints older rows on the same idle engine only after a local answer', async () => {
  rows = chatRows(12);
  const session = {...sessionFixtures[0], id: 'session-1', messages: rows};
  chatSessionStore.sessions = [session] as any;
  const add = jest.mocked(chatSessionStore.addMessageToCurrentSession);
  const original = add.getMockImplementation();
  add.mockImplementation(async row => {
    row.id = row.type === 'assistant_turn' ? 'answer' : 'prompt';
    rows.unshift(row);
  });
  try {
    const {result} = renderHook(() =>
      useChatSession({current: null}, user, assistant),
    );
    await act(async () => {
      await result.current.handleSendPress(textMessage, {localChatOnly: true});
    });
    expect(calls[0]).toBe(replyCall());
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(summaryCalls()).toHaveLength(1);
    expect(chatSessionStore.updateMessage).toHaveBeenCalledWith(
      'u0',
      'session-1',
      {
        metadata: {
          rollingSummary: {
            text: 'The user asked numbered questions.',
            throughId: expect.stringMatching(/^a/),
          },
        },
      },
    );
    expect(modelStore.isGenerationBusy).toBe(false);
  } finally {
    add.mockReset();
    if (original) {
      add.mockImplementation(original);
    }
  }
});

it.each([false, true])(
  'names a new local chat from its first exchange (preempted: %s)',
  async preempted => {
    const prompt = 'Why does the tide change?';
    const answer = 'The Moon pulls on the sea.';
    const title = 'How Lunar Tides Work';
    rows = [];
    chatSessionStore.activeSessionId = null;
    chatSessionStore.sessions = [];
    const add = jest.mocked(chatSessionStore.addMessageToCurrentSession);
    const original = add.getMockImplementation();
    add.mockImplementation(async row => {
      if (!chatSessionStore.activeSessionId) {
        chatSessionStore.activeSessionId = 'fresh';
        chatSessionStore.sessions = [
          {...sessionFixtures[0], id: 'fresh', title: prompt, messages: rows},
        ] as any;
      }
      row.id = String(rows.length);
      rows.unshift(row);
    });
    const engine = modelStore.engine!;
    const saved = chatSessionStore.updateSessionTitleBySessionId;
    const titleInputs: string[] = [];
    let answers = 0;
    jest
      .mocked(engine.completion)
      .mockImplementation(async (params, stream) => {
        if (stream) {
          const content = ++answers === 1 ? answer : 'Another answer';
          return {text: content, content};
        }
        titleInputs.push(JSON.stringify(params.messages));
        if (preempted && titleInputs.length === 1) {
          await new Promise<void>(resolve => {
            jest
              .mocked(engine.stopCompletion)
              .mockImplementationOnce(async () => resolve());
          });
          return {text: '', content: 'Discard This Stale Name'};
        }
        return {text: title, content: title};
      });
    try {
      const {result} = renderHook(() =>
        useChatSession({current: null}, user, assistant),
      );
      const sendLocal = (text: string) =>
        act(async () => {
          await result.current.handleSendPress(
            {...textMessage, text},
            {localChatOnly: true},
          );
        });
      await sendLocal(prompt);
      await waitFor(() => expect(titleInputs).toHaveLength(1));
      if (preempted) {
        expect(saved).not.toHaveBeenCalled();
        await sendLocal('A follow-up question');
        expect(engine.stopCompletion).toHaveBeenCalledTimes(1);
        expect(answers).toBe(2);
      }
      await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
      expect(saved).toHaveBeenCalledWith('fresh', title, expect.any(Function));
      expect(titleInputs).toHaveLength(preempted ? 2 : 1);
      for (const input of titleInputs) {
        expect(input).toContain(prompt);
        expect(input).toContain(answer);
        expect(input).not.toContain('follow-up');
        expect(input).not.toContain('Another answer');
      }
      expect(modelStore.isGenerationBusy).toBe(false);
    } finally {
      add.mockReset();
      if (original) {
        add.mockImplementation(original);
      }
    }
  },
);

describe('a summary after an answer, next to speech that waited for that answer', () => {
  const add = jest.mocked(chatSessionStore.addMessageToCurrentSession);
  const original = add.getMockImplementation();

  beforeEach(() => {
    rows = chatRows(12);
    chatSessionStore.sessions = [
      {...sessionFixtures[0], id: 'session-1', messages: rows},
    ] as any;
    let next = 0;
    add.mockImplementation(async row => {
      row.id = `new-${next++}`;
      rows.unshift(row);
    });
  });

  afterEach(() => {
    add.mockReset();
    if (original) {
      add.mockImplementation(original);
    }
  });

  /** Answers a question while a dictated segment waits, as dictation does. */
  async function answerThenDecode(gpu: boolean) {
    Object.assign(modelStore.context!, {gpu});
    const {result} = renderHook(() =>
      useChatSession({current: null}, user, assistant),
    );
    const ask = () =>
      result.current.handleSendPress(textMessage, {localChatOnly: true});
    let finish!: () => void;
    const written = new Promise<void>(resolve => (finish = resolve));
    let decode!: Promise<void>;
    await act(async () => {
      const sending = ask();
      decode = when(() => !asrStore.chatBusyOnCpu).then(() =>
        asrStore.trackDecode(() => written),
      );
      await sending;
      await new Promise(resolve => setTimeout(resolve, 30));
    });
    return {
      ask,
      finishDecode: async () => {
        finish();
        await decode;
      },
    };
  }

  it('starts only when the speech is written down', async () => {
    const {finishDecode} = await answerThenDecode(false);
    expect(asrStore.decodingOnCpu).toBe(true);
    expect(calls).toHaveLength(1);

    await act(finishDecode);
    await waitFor(() => expect(summaryCalls()).toHaveLength(1));
    await waitFor(() => expect(modelStore.isGenerationBusy).toBe(false));
  });

  it('gives way to a new question while it waits', async () => {
    const {ask, finishDecode} = await answerThenDecode(false);

    await act(async () => {
      const sending = ask();
      await finishDecode();
      await sending;
    });
    await waitFor(() => expect(summaryCalls()).toHaveLength(1));
    expect(calls).toHaveLength(3);
    expect(calls[2]).toBe(summaryCalls()[0]);
    await waitFor(() => expect(modelStore.isGenerationBusy).toBe(false));
  });

  it('does not wait with a model on the GPU', async () => {
    const {finishDecode} = await answerThenDecode(true);
    expect(summaryCalls()).toHaveLength(1);
    await act(finishDecode);
  });
});
