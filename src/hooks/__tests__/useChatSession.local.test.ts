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
import {chatSessionStore, modelStore, palStore, ttsStore} from '../../store';
import {defaultCompletionParams} from '../../utils/completionSettingsVersions';
import {assistant, user} from '../../utils/chat';
import {LIBRARY_CATALOG} from '../../utils/libraryCatalog';
import {ModelOrigin} from '../../utils/types';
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
