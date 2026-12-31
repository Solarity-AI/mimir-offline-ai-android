import {LlamaContext} from 'llama.rn';
import {renderHook, act} from '@testing-library/react-native';

import {models} from '../../../e2e/fixtures/verified-candidates.json';
import {textMessage} from '../../../jest/fixtures';
import {sessionFixtures} from '../../../jest/fixtures/chatSessions';
import {
  mockLlamaContextParams,
  modelsList,
} from '../../../jest/fixtures/models';
import {LocalCompletionEngine} from '../../api/completionEngines';
import {chatSessionRepository} from '../../repositories/ChatSessionRepository';
import {chatSessionStore, modelStore, palStore, ttsStore} from '../../store';
import {chatSessionStore as realChatStore} from '../../store/ChatSessionStore';
import {defaultCompletionParams} from '../../utils/completionSettingsVersions';
import {assistant, derivedText, user} from '../../utils/chat';
import {l10n} from '../../locales';
import {acquireKeepAwake} from '../../utils/keepAwake';
import {LIBRARY_CATALOG} from '../../utils/libraryCatalog';
import {ModelOrigin, type MessageType} from '../../utils/types';
import {
  useChatSession,
  type PreparedPrompt,
  type SendOptions,
} from '../useChatSession';

let context: LlamaContext;

beforeEach(() => {
  jest.clearAllMocks();
  const saved = {
    ...defaultCompletionParams,
    n_predict: 2,
    chat_template: 'old template',
    jinja: false,
    tools: [{type: 'function', function: {name: 'search'}}],
  };
  (
    chatSessionStore.getCurrentCompletionSettings as jest.Mock
  ).mockResolvedValue(saved);
  chatSessionStore.sessions = [
    {
      ...sessionFixtures[0],
      id: 'local-chat',
      activePalId: 'old',
      settingsSource: 'custom',
      completionSettings: saved,
      messages: [],
    },
  ];
  chatSessionStore.activeSessionId = 'local-chat';
  palStore.pals = [{id: 'old', systemPrompt: 'hidden prompt'}] as any;
  const model = {
    ...modelsList[0],
    stopWords: ['</think>', '<end>'],
    thinkingStartTag: '<think>',
    thinkingEndTag: '</think>',
  };
  modelStore.models = [model] as any;
  modelStore.activeModelId = model.id;
  modelStore.activeContextSettings = {n_ctx: 2048} as any;
  context = new LlamaContext(mockLlamaContextParams);
  (context.model as any).metadata = {
    'tokenizer.chat_template': 'model template',
  };
  modelStore.context = context;
  modelStore.engine = new LocalCompletionEngine(context);
});

const send = async () => {
  const {result} = renderHook(() =>
    useChatSession({current: null}, textMessage.author, {id: 'assistant-1'}),
  );
  await act(async () => {
    await result.current.handleSendPress(textMessage);
  });
};

const lastUpdate = () =>
  (chatSessionStore.updateActiveStepStreaming as jest.Mock).mock.calls.slice(
    -1,
  )[0]?.[2];

it('keeps the answer allowance available after thinking and closes the stream at the answer cap', async () => {
  (context.completion as jest.Mock).mockImplementation(
    async (params, onData) => {
      const tokens = [
        {reasoning_content: 'check'},
        {reasoning_content: 'check again'},
        {reasoning_content: 'check again', content: 'Paris'},
        {reasoning_content: 'check again', content: 'Paris.'},
        {reasoning_content: 'check again', content: 'Paris. More'},
      ];
      for (const token of tokens.slice(0, params.n_predict)) {
        onData(token);
      }
      return {text: 'check again</think>Paris. More', interrupted: true};
    },
  );
  await send();
  expect(lastUpdate()).toMatchObject({
    content: 'Paris.',
    reasoningContent: 'check again',
  });
  expect(context.stopCompletion).toHaveBeenCalledTimes(1);
});

it('keeps the text and accepts the next message after a reply gets stuck', async () => {
  jest.useFakeTimers();
  try {
    (chatSessionStore.updateMessage as jest.Mock).mockClear();
    (context.completion as jest.Mock).mockImplementation((_params, onData) => {
      onData({token: 'Par', content: 'Par'});
      return new Promise(() => {});
    });
    const {result} = renderHook(() =>
      useChatSession({current: null}, textMessage.author, {id: 'assistant-1'}),
    );
    let sent = false;
    await act(async () => {
      result.current.handleSendPress(textMessage).then(() => {
        sent = true;
      });
      await jest.advanceTimersByTimeAsync(70_000);
    });

    expect(context.stopCompletion).toHaveBeenCalled();
    expect(lastUpdate()).toMatchObject({content: 'Par'});
    expect(sent).toBe(true);
    expect(modelStore.isGenerationBusy).toBe(false);
  } finally {
    jest.useRealTimers();
  }
});

it('commits a late authoritative answer even when the stream stopped at reasoning', async () => {
  (context.completion as jest.Mock).mockImplementation(
    async (_params, onData) => {
      onData({reasoning_content: 'check'});
      return {
        text: 'check</think>Paris.',
        content: 'Paris.',
        reasoning_content: 'check',
      };
    },
  );
  await send();
  expect(lastUpdate()).toEqual({reasoningContent: 'check', content: 'Paris.'});
});

it('uses the embedded template and ignores hidden settings, tools and voice in a saved chat', async () => {
  (context.completion as jest.Mock).mockResolvedValue({
    text: 'Hi',
    content: 'Hi',
  });
  await send();
  const params = (context.completion as jest.Mock).mock.calls[0][0];
  expect(params.jinja).toBe(true);
  expect(params.chat_template).toBeUndefined();
  expect(params.chatTemplate).toBeUndefined();
  expect(params.tools).toBeUndefined();
  expect(params.stop).toEqual(['<end>']);
  expect(JSON.stringify(params.messages)).not.toContain('hidden prompt');
  expect(ttsStore.onAssistantMessageComplete).not.toHaveBeenCalled();
});

it('sends the instructions of the chat as the only system message', async () => {
  const [model] = modelStore.models;
  modelStore.models = [
    {
      ...model,
      chatTemplate: {...model.chatTemplate, systemPrompt: 'Preset prompt'},
    },
  ] as any;
  chatSessionStore.sessions[0].systemPrompt = 'Answer like a pirate';
  (context.completion as jest.Mock).mockResolvedValue({
    text: 'Hi',
    content: 'Hi',
  });
  await send();
  const {messages} = (context.completion as jest.Mock).mock.calls[0][0];
  expect(messages.filter((m: any) => m.role === 'system')).toEqual([
    {role: 'system', content: 'Answer like a pirate'},
  ]);
});

// Loads the listed file of the catalog file with this id.
const loadCatalogModel = (id: string) => {
  const {sha256} = models.find(m => m.id === id)!;
  const entry = LIBRARY_CATALOG.find(m => m.sha256 === sha256)!;
  modelStore.models = [
    {
      ...modelsList[0],
      id: entry.id,
      origin: ModelOrigin.HF,
      filename: entry.hfFilename,
      size: entry.sizeBytes,
      hash: sha256,
    },
  ] as any;
  modelStore.activeModelId = entry.id;
};

it("answers with the values of the loaded model's maker, also after a switch in the same chat", async () => {
  (context.completion as jest.Mock).mockResolvedValue({
    text: 'Hi',
    content: 'Hi',
  });
  const sent = async () => {
    await send();
    const [params] = (context.completion as jest.Mock).mock.calls.slice(-1)[0];
    const {temperature, top_k, top_p, min_p} = params;
    const {penalty_repeat, penalty_present} = params;
    return {temperature, top_k, top_p, min_p, penalty_repeat, penalty_present};
  };

  loadCatalogModel('small-01');
  expect(await sent()).toEqual({
    temperature: 0.1,
    top_k: 50,
    top_p: defaultCompletionParams.top_p,
    min_p: defaultCompletionParams.min_p,
    penalty_repeat: 1.1,
    penalty_present: defaultCompletionParams.penalty_present,
  });

  loadCatalogModel('small-02');
  expect(await sent()).toEqual({
    temperature: 1,
    top_k: 20,
    top_p: 0.95,
    min_p: 0,
    penalty_repeat: 1,
    penalty_present: 1.5,
  });
  expect(chatSessionStore.sessions[0].completionSettings.temperature).toBe(
    defaultCompletionParams.temperature,
  );
});

it('never sends a local-only chat through a restored remote engine', async () => {
  modelStore.models = [{...modelsList[0], origin: ModelOrigin.REMOTE}] as any;
  (context.completion as jest.Mock).mockResolvedValue({
    text: 'Hi',
    content: 'Hi',
  });
  await send();
  expect(context.completion).not.toHaveBeenCalled();
});

it('uses custom delimiters and prompt-open state on a raw-only stream', async () => {
  (context.getFormattedChat as jest.Mock).mockResolvedValue({
    type: 'jinja',
    prompt: 'model<notes>',
    thinking_start_tag: '<notes>',
    thinking_end_tag: '</notes>',
    thinking_forced_open: true,
  });
  (context.completion as jest.Mock).mockImplementation(
    async (_params, onData) => {
      for (const raw of [
        'first',
        'first thought',
        'first thought</notes>',
        'first thought</notes>Paris',
      ]) {
        onData({content: raw, accumulated_text: raw});
      }
      return {text: 'first thought</notes>Paris.'};
    },
  );
  await send();
  expect(context.getFormattedChat).toHaveBeenCalledWith(
    expect.any(Array),
    undefined,
    expect.objectContaining({jinja: true, reasoning_format: 'auto'}),
  );
  expect(context.stopCompletion).not.toHaveBeenCalled();
  expect(lastUpdate()).toMatchObject({
    content: 'Paris.',
    reasoningContent: 'first thought',
  });
});

it('does not send or mutate historical tool payloads and thinking', async () => {
  const row = {
    id: 'earlier',
    type: 'assistant_turn',
    author: {id: 'assistant-1'},
    steps: [
      {
        content: 'Visible answer',
        reasoningContent: 'private thought',
        toolCalls: [{id: 'call', function: {name: 'search', arguments: '{}'}}],
        toolOutcomes: [{callId: 'call', responseContent: 'old tool result'}],
      },
    ],
  };
  jest
    .spyOn(chatSessionStore, 'currentSessionMessages', 'get')
    .mockReturnValue([row] as any);
  (context.completion as jest.Mock).mockResolvedValue({
    text: 'Hi',
    content: 'Hi',
  });
  await send();
  const messages = JSON.stringify(
    (context.completion as jest.Mock).mock.calls[0][0].messages,
  );
  expect(messages).toContain('Visible answer');
  expect(messages).not.toMatch(/private thought|old tool result|search/);
  expect(row.steps[0].reasoningContent).toBe('private thought');
  expect(row.steps[0].toolCalls).toHaveLength(1);
});

it('checks merged callbacks against the tokenizer and persists only answer tokens', async () => {
  context.tokenize = jest.fn().mockResolvedValue({tokens: [11, 12, 13]});
  context.detokenize = jest.fn().mockResolvedValue('Paris.');
  (context.completion as jest.Mock).mockImplementation(
    async (_params, onData) => {
      onData({reasoning_content: 'check', content: 'Paris. Extra'});
      return {
        text: 'check</think>Paris. Extra',
        reasoning_content: 'check',
        content: 'Paris. Extra',
      };
    },
  );
  await send();
  expect(context.tokenize).toHaveBeenCalledWith('Paris. Extra');
  expect(context.detokenize).toHaveBeenCalledWith([11, 12]);
  expect(lastUpdate()).toEqual({content: 'Paris.', reasoningContent: 'check'});
});

it('keeps generated text when the native tokenizer is unavailable', async () => {
  context.tokenize = jest.fn().mockRejectedValue(new Error('unavailable'));
  context.detokenize = jest.fn();
  (context.completion as jest.Mock).mockResolvedValue({
    text: 'Paris.',
    content: 'Paris.',
  });
  await send();
  expect(lastUpdate().content).toBe('Paris.');
  expect(context.detokenize).not.toHaveBeenCalled();
});

it('makes room for an unusually large native template while retaining the system prompt', async () => {
  const model = modelStore.models[0];
  modelStore.models = [
    {
      ...model,
      chatTemplate: {...model.chatTemplate, systemPrompt: 'Be concise.'},
    },
  ] as any;
  const rows = Array.from({length: 12}, (_, i) => ({
    id: String(i),
    type: 'text',
    author: i % 2 === 0 ? assistant : user,
    text: 'old text ' + i,
  }));
  jest
    .spyOn(chatSessionStore, 'currentSessionMessages', 'get')
    .mockReturnValue(rows as any);
  (context.getFormattedChat as jest.Mock).mockImplementation(
    async messages => ({
      type: 'jinja',
      prompt: 'x'.repeat(200 * messages.length),
    }),
  );
  context.tokenize = jest.fn(async (text: string) => ({
    tokens: Array(text.length).fill(1),
  })) as any;
  (context.completion as jest.Mock).mockResolvedValue({
    text: 'Hi',
    content: 'Hi',
  });
  await send();
  const messages = (context.completion as jest.Mock).mock.calls[0][0].messages;
  // A third of the context stays free for the reply.
  expect(messages.length * 200).toBeLessThanOrEqual(2048 * 0.67);
  expect(messages[0]).toEqual({role: 'system', content: 'Be concise.'});
  expect(messages[messages.length - 1].content).toBe(textMessage.text);
  expect(rows).toHaveLength(12);
});

describe('a question about documents', () => {
  const sources = [{index: 1, docId: 'a', title: 'A', page: 3}];
  const ask = async (
    preparePrompt: SendOptions['preparePrompt'],
    during?: (stop: () => void) => void,
  ) => {
    const {result} = renderHook(() =>
      useChatSession({current: null}, textMessage.author, {id: 'assistant-1'}),
    );
    await act(async () => {
      const sent = result.current.handleSendPress(textMessage, {
        localChatOnly: true,
        preparePrompt,
      });
      await new Promise(resolve => setImmediate(resolve));
      during?.(result.current.handleStopPress);
      await sent;
    });
  };
  const added = () =>
    (chatSessionStore.addMessageToSession as jest.Mock).mock.calls;

  beforeEach(() => {
    (context.completion as jest.Mock).mockResolvedValue({
      text: 'Hi [1]',
      content: 'Hi [1]',
    });
  });

  it('gives the model the prepared text, and the chat the question and the sources', async () => {
    const prepare = jest.fn().mockResolvedValue({
      text: 'Excerpts and question',
      metadata: {sources},
    });
    await ask(prepare);
    expect(prepare.mock.calls[0][0]).toMatchObject({
      maxTokens: 1024,
      signal: {aborted: false},
    });
    const [params] = (context.completion as jest.Mock).mock.calls[0];
    expect(params.messages.at(-1)).toEqual({
      role: 'user',
      content: 'Excerpts and question',
    });
    const [[question]] = (
      chatSessionStore.addMessageToCurrentSession as jest.Mock
    ).mock.calls;
    expect(question.text).toBe(textMessage.text);
    expect(added()).toEqual([
      [
        'local-chat',
        expect.objectContaining({
          type: 'assistant_turn',
          metadata: expect.objectContaining({sources}),
        }),
      ],
    ]);
  });

  it('answers in the chat that asked, also when another one is open by now', async () => {
    let finish!: (prompt: PreparedPrompt) => void;
    await ask(
      () => new Promise(resolve => (finish = resolve)),
      () => {
        chatSessionStore.activeSessionId = 'other';
        finish({text: 'Excerpts', metadata: {sources}});
      },
    );
    expect(added().map(([id]) => id)).toEqual(['local-chat']);
    expect(chatSessionStore.addMessageToCurrentSession).toHaveBeenCalledTimes(
      1,
    );
    expect(context.completion).toHaveBeenCalledTimes(1);
  });

  it('shows why there is no answer, and does not ask the model', async () => {
    await ask(async () => ({notice: 'No text was found'}));
    expect(context.completion).not.toHaveBeenCalled();
    expect(added()).toEqual([
      ['local-chat', expect.objectContaining({text: 'No text was found'})],
    ]);
    expect(chatSessionStore.restoreUnsentText).toHaveBeenCalledWith(
      'local-chat',
      textMessage.text,
    );
  });

  it.each([
    ['the user', (stop: () => void) => stop(), 0],
    // For example in the background: the user did not ask for it.
    ['the app', () => modelStore.abortActiveGeneration(), 1],
  ])(
    'can be stopped by %s while the documents are searched',
    async (_, during, restored) => {
      let signal: AbortSignal | undefined;
      await ask(room => {
        signal = room.signal;
        return new Promise(() => {});
      }, during);
      expect(signal?.aborted).toBe(true);
      expect(context.completion).not.toHaveBeenCalled();
      expect(added()).toEqual([]);
      expect(chatSessionStore.restoreUnsentText).toHaveBeenCalledTimes(
        restored,
      );
    },
  );
});

describe('a question that got no answer', () => {
  const stores = jest.requireMock('../../store');
  const mockChatStore = stores.chatSessionStore;
  const question = 'How long does the battery last?';
  type Ask = {
    preparePrompt?: SendOptions['preparePrompt'];
    during?: () => unknown;
  };
  const search: Ask = {preparePrompt: () => new Promise(() => {})};
  /** The rows in the database: they are all that is left when Android ends the app. */
  let saved: MessageType.Any[];

  // The real chat store, so that the ids of the rows and the messages of the
  // chat are those of the app. Only the database is a list.
  beforeEach(() => {
    let last = 0;
    saved = [];
    const save = (message: MessageType.Any) => {
      saved.push({...message, id: `row-${++last}`});
      return saved[saved.length - 1];
    };
    const settings = {getSettings: () => defaultCompletionParams};
    const database = chatSessionRepository as any;
    jest
      .spyOn(database, 'createSession')
      .mockImplementation(async (title: any, messages: any) => {
        messages.forEach(save);
        return {id: 'new-chat', title, date: new Date().toISOString()};
      });
    jest.spyOn(database, 'getSessionById').mockImplementation(async () => ({
      messages: saved.map(row => ({toMessageObject: () => ({...row})})),
      completionSettings: settings,
    }));
    jest
      .spyOn(database, 'addMessageToSession')
      .mockImplementation(async (_: any, message: any) => save(message));
    jest
      .spyOn(database, 'deleteMessage')
      .mockImplementation(async (id: any) => {
        saved = saved.filter(row => row.id !== id);
      });
    realChatStore.sessions = [
      {
        ...sessionFixtures[0],
        id: 'local-chat',
        title: 'Batteries',
        settingsSource: 'pal',
        completionSettings: defaultCompletionParams,
        messages: [],
      },
    ] as any;
    realChatStore.activeSessionId = 'local-chat';
    realChatStore.sessionDrafts.clear();
    stores.chatSessionStore = realChatStore;
    answerWith({content: 'All day.', text: 'All day.'});
  });

  afterEach(() => {
    stores.chatSessionStore = mockChatStore;
  });

  const answerWith = (result: object) =>
    (context.completion as jest.Mock).mockImplementation(
      async (_params, onData) => {
        onData?.(result);
        return result;
      },
    );

  /** The model gives these words, then goes on until it is stopped. */
  const answerUntilStopped = (words: object, error?: Error): Ask => {
    let end = () => {};
    (context.completion as jest.Mock).mockImplementationOnce(
      (_params, onData) =>
        new Promise((resolve, reject) => {
          onData?.(words);
          end = () =>
            error
              ? reject(error)
              : resolve({text: '', content: '', ...words, interrupted: true});
        }),
    );
    (context.stopCompletion as jest.Mock).mockImplementation(async () => end());
    return {};
  };

  /** 1 open chat page, for all the questions of a test. */
  const openChat = () => {
    const {result} = renderHook(() =>
      useChatSession({current: null}, user, assistant),
    );
    const home = () => modelStore.abortActiveGeneration();
    const stop = () => result.current.handleStopPress();
    const ask = async (text: string, {preparePrompt, during}: Ask = {}) => {
      let sent!: Promise<unknown>;
      await act(async () => {
        sent = result.current.handleSendPress(
          {type: 'text', text},
          {localChatOnly: true, preparePrompt},
        );
        await new Promise(resolve => setTimeout(resolve, 20));
      });
      await act(async () => {
        await during?.();
        await sent;
      });
    };
    /** Sends what stands in the field, as the send button does. */
    const askAgain = async (more = '') => {
      const text = field() + more;
      realChatStore.clearDraft(realChatStore.activeSessionId!);
      await ask(text);
    };
    return {ask, askAgain, home, stop};
  };

  const field = () => realChatStore.getDraft(realChatStore.activeSessionId!);
  const shown = () =>
    realChatStore.currentSessionMessages
      .map(row => derivedText(row) || 'no answer')
      .reverse();

  const ids = () =>
    realChatStore.currentSessionMessages.map(row => row.id).reverse();
  /** The chat as the engine got it, without the system prompt. */
  const readByModel = () =>
    (context.completion as jest.Mock).mock.lastCall[0].messages
      .filter((row: any) => row.role !== 'system')
      .map((row: any) => row.content);

  it.each(['question', 'answer', 'document question'] as const)(
    'keeps a reply with its question if another chat opens during the %s write',
    async phase => {
      realChatStore.sessions.push({
        ...realChatStore.sessions[0],
        id: 'other',
        title: 'Another chat',
        messages: [],
      });
      const insert = jest.mocked(chatSessionRepository.addMessageToSession);
      const write = insert.getMockImplementation()!;
      insert.mockImplementation(async (...args) => {
        const row = await write(...args);
        if (insert.mock.calls.length === (phase === 'answer' ? 2 : 1)) {
          realChatStore.activeSessionId = 'other';
        }
        return row;
      });
      await openChat().ask(
        question,
        phase === 'document question'
          ? {preparePrompt: async () => ({text: 'Excerpts', metadata: {}})}
          : {},
      );
      expect(realChatStore.activeSessionId).toBe('other');
      expect(insert.mock.calls.map(([id]) => id)).toEqual([
        'local-chat',
        'local-chat',
      ]);
      expect(realChatStore.currentSessionMessages).toEqual([]);
      realChatStore.activeSessionId = 'local-chat';
      expect(shown()).toEqual([question, 'All day.']);
    },
  );

  const places: Array<[string, string | null]> = [
    ['an open chat', 'local-chat'],
    ['a new chat', null],
  ];
  const phases: Array<[string, () => Ask]> = [
    ['while it searches the documents', () => search],
    ['before the 1st word', () => answerUntilStopped({})],
    [
      'while the model thinks',
      () => answerUntilStopped({reasoning_content: 'The battery'}),
    ],
    [
      'while the model reads the text of the documents',
      () => ({
        ...answerUntilStopped({}),
        preparePrompt: async () => ({text: 'Excerpts', metadata: {}}),
      }),
    ],
    [
      'when the model ends with an error',
      () => answerUntilStopped({}, new Error('context released')),
    ],
  ];

  describe.each(places)('in %s', (_place, sessionId) => {
    beforeEach(() => {
      realChatStore.activeSessionId = sessionId;
    });

    it.each(phases.slice(1))(
      'keeps an interrupted reply instead of copying a sent question into the draft %s',
      async (_phase, begin) => {
        const {ask, home} = openChat();
        await ask(question, {...begin(), during: home});
        expect(field()).toBe('');
        expect(saved.map(row => row.type)).toEqual(['text', 'assistant_turn']);
        expect(derivedText(saved[0])).toBe(question);
        expect(
          realChatStore.currentSessionMessages[0].metadata?.interrupted,
        ).toBe(true);
        await ask(question);
        expect(shown()).toEqual([question, 'All day.']);
        expect(readByModel()).toEqual([question]);
        expect(field()).toBe('');
      },
    );

    it.each(phases.slice(0, 1))(
      'comes back after Home %s, and a new send shows it 1 time',
      async (_phase, begin) => {
        const {ask, askAgain, home} = openChat();
        await ask(question, {...begin(), during: home});
        expect(shown()).toEqual([question]);
        // Android can end the app now: the field is empty then.
        expect(saved.map(derivedText)).toEqual([question]);
        expect(field()).toBe(question);

        await askAgain();
        expect(shown()).toEqual([question, 'All day.']);
        expect(readByModel()).toEqual([question]);
        expect(field()).toBe('');
      },
    );

    it('comes back with a notice under it, and a new send takes the place of both', async () => {
      const {ask, askAgain} = openChat();
      await ask(question, {
        preparePrompt: async () => ({notice: 'No text was found'}),
      });
      expect(shown()).toEqual([question, 'No text was found']);
      expect(field()).toBe(question);
      // Without the ids of the database, no row could be deleted.
      const old = saved.map(row => row.id);
      expect(ids()).toEqual(old);

      await askAgain();
      expect(shown()).toEqual([question, 'All day.']);
      expect(saved.filter(row => old.includes(row.id))).toEqual([]);
      expect(readByModel()).toEqual([question]);
    });

    it.each<[string, () => unknown]>([
      [
        'before the run starts',
        () =>
          (modelStore.acquireGeneration as jest.Mock).mockResolvedValueOnce(
            null,
          ),
      ],
      ['and its context is gone', () => (modelStore.context = undefined)],
    ])('comes back when the model is freed %s', async (_when, free) => {
      const {ask} = openChat();
      free();
      await ask(question);
      expect(shown()).toEqual([l10n.en.chat.modelNotLoaded]);
      expect(field()).toBe(question);
    });

    it.each(phases.slice(0, 4))(
      'stays in the chat after Stop %s, and the field stays empty',
      async (_phase, begin) => {
        const {ask, stop} = openChat();
        await ask(question, {...begin(), during: stop});
        const stopped = shown();
        expect(stopped[0]).toBe(question);
        expect(field()).toBe('');

        await ask(question);
        expect(shown()).toEqual([...stopped, question, 'All day.']);
      },
    );
  });

  it('protects local generation from Thinking until the answer has been saved', async () => {
    const {ask} = openChat();
    (context.completion as jest.Mock).mockImplementationOnce(
      async (_params, onData) => {
        onData?.({reasoning_content: 'Checking'});
        expect(acquireKeepAwake).toHaveBeenLastCalledWith({localAnswer: true});
        return {
          reasoning_content: 'Checking',
          content: 'All day.',
          text: 'All day.',
        };
      },
    );
    await ask(question);
    expect(shown()).toEqual([question, 'All day.']);
    const release = jest.mocked(acquireKeepAwake).mock.results[0].value;
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('keeps the words that the model gave before Home', async () => {
    const {ask, home} = openChat();
    answerUntilStopped({content: 'All'});
    await ask(question, {during: home});
    expect(shown()).toEqual([question, 'All']);
    expect(realChatStore.currentSessionMessages[0].metadata?.interrupted).toBe(
      true,
    );
    expect(field()).toBe('');
  });

  it.each([{stopped_limit: 1}, {truncated: true}, {context_full: true}])(
    'marks an answer cut during thinking by %j and keeps the thinking',
    async reason => {
      answerWith({
        ...reason,
        text: '<think>Calculating',
        reasoning_content: 'Calculating',
        content: '',
        interrupted: false,
      });
      await openChat().ask(question);
      expect(realChatStore.currentSessionMessages[0]).toMatchObject({
        type: 'assistant_turn',
        steps: [{reasoningContent: 'Calculating'}],
        metadata: {interrupted: true},
      });
    },
  );

  it('does not mark a completed answer at the chosen answer limit as cut', async () => {
    answerWith({
      stopped_limit: 1,
      reasoning_content: 'Calculating',
      content: 'All day.',
      text: 'All day.',
    });
    await openChat().ask(question);
    expect(shown()).toEqual([question, 'All day.']);
    expect(
      realChatStore.currentSessionMessages[0].metadata?.interrupted,
    ).toBeUndefined();
  });

  it('retries a cut thinking step in the open chat without duplicating the question', async () => {
    const {ask} = openChat();
    answerWith({
      reasoning_content: 'Calculating',
      text: '<think>Calculating',
      stopped_limit: 1,
    });
    await ask(question);
    answerWith({content: 'All day.', text: 'All day.'});
    await ask(question);
    expect(shown()).toEqual([question, 'All day.']);
    expect(readByModel()).toEqual([question]);
  });

  // A new hook after a restart has no memory of the original generation.
  const restoreAttempt = (kind: 'partial' | 'interrupted' | 'prompt') => {
    saved = [
      {type: 'text', author: user, id: 'prior-question', text: question},
    ];
    if (kind !== 'prompt') {
      saved.push({
        type: 'assistant_turn',
        author: assistant,
        id: 'prior-answer',
        steps: [{partial: kind === 'partial', content: 'Half'}],
        metadata: {interrupted: kind === 'interrupted'},
      });
    }
    realChatStore.sessions[0].messages = [...saved].reverse();
  };

  it.each(['partial', 'interrupted', 'prompt'] as const)(
    'replaces a saved %s attempt only after the replacement is stored',
    async kind => {
      restoreAttempt(kind);
      const old = ids();
      const insert = jest.mocked(chatSessionRepository.addMessageToSession);
      await openChat().ask(question);
      expect(shown()).toEqual([question, 'All day.']);
      expect(readByModel()).toEqual([question]);
      expect(saved.map(row => row.id)).toEqual(ids());
      const removed = jest.mocked(chatSessionRepository.deleteMessage);
      expect(removed.mock.calls.map(([id]) => id).sort()).toEqual(old.sort());
      expect(removed.mock.invocationCallOrder[0]).toBeGreaterThan(
        insert.mock.invocationCallOrder[0],
      );
    },
  );

  it('keeps a saved partial answer if the retry cannot be written', async () => {
    restoreAttempt('partial');
    const {result} = renderHook(() =>
      useChatSession({current: null}, user, assistant),
    );
    jest
      .mocked(chatSessionRepository.addMessageToSession)
      .mockRejectedValueOnce(new Error('Storage unavailable'));
    await expect(
      result.current.handleSendPress(
        {type: 'text', text: question},
        {localChatOnly: true},
      ),
    ).rejects.toThrow('Storage unavailable');
    expect(shown()).toEqual([question, 'Half']);
    expect(chatSessionRepository.deleteMessage).not.toHaveBeenCalled();
  });

  it('keeps the previous answer if generation stops during the retry', async () => {
    restoreAttempt('partial');
    answerWith({interrupted: true, text: '', content: ''});
    await openChat().ask(question);
    expect(shown().slice(0, 2)).toEqual([question, 'Half']);
    expect(chatSessionRepository.deleteMessage).not.toHaveBeenCalled();
  });

  it('never replaces a damaged message on a repeated question', async () => {
    restoreAttempt('interrupted');
    realChatStore.currentSessionMessages[0].metadata = {
      damaged: true,
      interrupted: true,
    };
    await openChat().ask(question);
    expect(shown().slice(0, 2)).toEqual([question, 'Half']);
    expect(chatSessionRepository.deleteMessage).not.toHaveBeenCalled();
  });

  it('keeps the last thinking chunk on an immediate native failure', async () => {
    (context.completion as jest.Mock).mockImplementationOnce(
      async (_params, onData) => {
        onData({reasoning_content: 'Calculating'});
        throw new Error('native failure');
      },
    );
    await openChat().ask(question);
    expect(realChatStore.currentSessionMessages[0]).toMatchObject({
      type: 'assistant_turn',
      steps: [{reasoningContent: 'Calculating'}],
      metadata: {interrupted: true},
    });
  });

  it('does not send a retry without a stored question id', async () => {
    restoreAttempt('partial');
    (
      chatSessionRepository.addMessageToSession as jest.Mock
    ).mockResolvedValueOnce(null);
    await openChat().ask(question);
    expect(shown()).toEqual([question, 'Half']);
    expect(context.completion).not.toHaveBeenCalled();
    expect(chatSessionRepository.deleteMessage).not.toHaveBeenCalled();
  });

  it('does not send a retry into a chat opened while the question is saved', async () => {
    restoreAttempt('partial');
    realChatStore.sessions.push({
      ...realChatStore.sessions[0],
      id: 'other',
      messages: [],
    });
    (
      chatSessionRepository.addMessageToSession as jest.Mock
    ).mockImplementationOnce(async () => {
      realChatStore.activeSessionId = 'other';
      return {id: 'new-question'};
    });
    await openChat().ask(question);
    expect(context.completion).not.toHaveBeenCalled();
    expect(chatSessionRepository.deleteMessage).not.toHaveBeenCalled();
    expect(realChatStore.currentSessionMessages).toEqual([]);
  });

  it('keeps a saved partial answer if a different question quotes it', async () => {
    restoreAttempt('partial');
    await openChat().ask(question + ' And in winter?');
    expect(shown()).toEqual([
      question,
      'Half',
      question + ' And in winter?',
      'All day.',
    ]);
    expect(chatSessionRepository.deleteMessage).not.toHaveBeenCalled();
  });

  it('keeps the thinking of an answer that failed, and marks it as interrupted', async () => {
    const {ask} = openChat();
    answerUntilStopped(
      {reasoning_content: 'The battery'},
      new Error('native failure'),
    );
    await ask(question, {
      during: async () => {
        // The words reach the chat in batches.
        await new Promise(resolve => setTimeout(resolve, 60));
        context.stopCompletion();
      },
    });
    const [turn] = realChatStore.currentSessionMessages;
    expect(turn).toMatchObject({
      type: 'assistant_turn',
      steps: [{reasoningContent: 'The battery'}],
      metadata: {interrupted: true},
    });
    expect(field()).toBe('');
  });

  it('marks an answer that was stopped, and not one that finished', async () => {
    const {ask, stop} = openChat();
    answerUntilStopped({reasoning_content: 'The battery'});
    await ask(question, {during: stop});
    const newest = () => realChatStore.currentSessionMessages[0].metadata;
    expect(newest()?.interrupted).toBe(true);
    await ask(question);
    expect(newest()?.completionResult).toBeTruthy();
    expect(newest()?.interrupted).toBeUndefined();
  });

  it('comes back in the chat that asked when another one is opened during the notice', async () => {
    const {ask} = openChat();
    (modelStore.acquireGeneration as jest.Mock).mockResolvedValueOnce(null);
    jest
      .spyOn(chatSessionRepository as any, 'addMessageToSession')
      .mockImplementationOnce(async () => {
        realChatStore.activeSessionId = 'other';
        return {id: 'row-1'};
      });
    await ask(question);
    expect(realChatStore.getDraft('local-chat')).toBe(question);
  });

  it('stays in the chat when another question is sent', async () => {
    const {ask, home} = openChat();
    await ask(question, {...search, during: home});
    await ask('Which colours are there?');
    expect(shown()).toEqual([question, 'Which colours are there?', 'All day.']);
  });

  it('goes 1 time to the model, after an older question and its answer', async () => {
    const {ask, askAgain, home} = openChat();
    await ask('Which colours are there?');
    await ask(question, {...search, during: home});
    await askAgain();
    expect(readByModel()).toEqual([
      'Which colours are there?',
      'All day.',
      question,
    ]);
  });

  it('goes 1 time to the model when more is written behind it', async () => {
    const {ask, askAgain, home} = openChat();
    await ask(question, {...search, during: home});
    await askAgain(' And in winter?');
    const longer = question + ' And in winter?';
    expect(shown()).toEqual([longer, 'All day.']);
    expect(readByModel()).toEqual([longer]);
  });
});
