import React from 'react';
import {Alert, Text} from 'react-native';
import {observable, runInAction} from 'mobx';
import {createDrawerNavigator} from '@react-navigation/drawer';

import {act, fireEvent, render, waitFor} from '../../../../jest/test-utils';
import {modelsList} from '../../../../jest/fixtures/models';
import {l10n} from '../../../locales';
import {DocumentQuestionError} from '../../../services/rag/cite';
import {
  asrStore,
  chatSessionStore,
  documentStore,
  modelStore,
} from '../../../store';
import {ModelOrigin} from '../../../utils/types';
import {RECOMMENDED_DEFAULT_MODELS} from '../../../utils/recommendedModels';
import type {StoredDocument} from '../../../repositories/DocumentRepository';
import {assistant, user} from '../../../utils/chat';
import type {MessageType} from '../../../utils/types';
import {SimpleChat} from '../Chat';
import {Conversation} from '../Conversation';
import {isUncensoredModel} from '../library';
import {applyPreset} from '../promptPresets';

const mockSend = jest.fn().mockResolvedValue(undefined);
const mockStartMic = jest.fn();
jest.mock('../../../hooks/useChatSession', () => ({
  useChatSession: () => ({
    handleSendPress: mockSend,
    handleStopPress: jest.fn(),
  }),
}));
jest.mock('../../../hooks/useVoiceCapture', () => ({
  useVoiceCapture: () => ({
    start: mockStartMic,
    cancel: jest.fn(),
    stop: jest.fn(),
  }),
}));

const mockWindow = jest.fn(() => ({
  width: 360,
  height: 780,
  scale: 1,
  fontScale: 1,
}));
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => mockWindow(),
}));

const Drawer = createDrawerNavigator();
const Models = () => <Text>Choose a downloaded model</Text>;
const Documents = () => <Text>Imported files</Text>;
const Reader = ({route}: {route: {params?: object}}) => (
  <Text>{JSON.stringify(route.params)}</Text>
);
const testModel = {...modelsList[0], name: 'Local model', isDownloaded: true};

function renderChat() {
  return render(
    <Drawer.Navigator screenOptions={{headerShown: false}}>
      <Drawer.Screen name="Chat" component={SimpleChat} />
      <Drawer.Screen name="Models" component={Models} />
      <Drawer.Screen name="Documents" component={Documents} />
      <Drawer.Screen name="Document" component={Reader} />
    </Drawer.Navigator>,
    {withSafeArea: true, withNavigation: true, withBottomSheetProvider: true},
  );
}

beforeEach(() => {
  runInAction(() => {
    modelStore.models = [testModel];
    modelStore.activeModelId = testModel.id;
    modelStore.engine = {completion: jest.fn(), stopCompletion: jest.fn()};
    asrStore.userASROverride = true;
    asrStore.selectedTier = 'base';
    asrStore.downloadStates.base = 'ready';
    asrStore.captureState = 'idle';
  });
});

it('offers setup, with no send control, when no local engine is ready', () => {
  runInAction(() => {
    modelStore.engine = undefined;
  });
  const view = renderChat();
  expect(view.getByTestId('model-start')).toBeTruthy();
  expect(view.queryByTestId('chat-input')).toBeNull();
});

it('does not send chat to a saved remote model', () => {
  runInAction(() => {
    modelStore.models = [{...testModel, origin: ModelOrigin.REMOTE}];
  });
  const view = renderChat();
  expect(view.getByTestId('model-start')).toBeTruthy();
  expect(view.queryByTestId('send-button')).toBeNull();
  expect(mockSend).not.toHaveBeenCalled();
});

it('offers instructions for the chat only while a model can answer', () => {
  const view = renderChat();
  expect(view.getByTestId('chat-instructions')).toBeTruthy();
  act(() => {
    runInAction(() => {
      modelStore.engine = undefined;
    });
  });
  expect(view.queryByTestId('chat-instructions')).toBeNull();
});

it('offers the thinking switch only for a model that can think', () => {
  runInAction(() => {
    modelStore.models = [
      {...testModel, reasoning: undefined, supportsThinking: true},
    ];
  });
  const view = renderChat();
  expect(view.getByTestId('chat-thinking')).toBeTruthy();
  act(() => {
    runInAction(() => {
      modelStore.models = [
        {...testModel, reasoning: undefined, supportsThinking: false},
      ];
    });
  });
  expect(view.queryByTestId('chat-thinking')).toBeNull();
});

it('sends any of the 3 examples directly to the offline model', async () => {
  const view = renderChat();
  for (const prompt of [
    'Explain how tides work',
    'Help me plan a day trip',
    'Write a 3-line poem',
  ]) {
    await act(async () => {
      fireEvent.press(view.getByText(prompt));
    });
    expect(mockSend).toHaveBeenCalledWith(
      {text: prompt, type: 'text'},
      {localChatOnly: true},
    );
  }
});

it.each([
  ['Summarize', 'Summarize this text in a few sentences:'],
  ['Translate', 'Translate this text into English:'],
  ['Rewrite', 'Rewrite this text so that it is clear and correct:'],
])(
  'starts a message with %s, keeps the typed text and sends nothing yet',
  async (label, prompt) => {
    const drafts = observable.map<string, string>();
    const readDraft = jest.mocked(chatSessionStore.getDraft);
    const saveDraft = jest.mocked(chatSessionStore.saveDraft);
    readDraft.mockImplementation(id => drafts.get(id) ?? '');
    saveDraft.mockImplementation((id, text) => {
      drafts.set(id, text);
    });
    try {
      const view = renderChat();
      const input = () => view.getByTestId('chat-input');
      mockSend.mockClear();

      fireEvent.press(view.getByText(label));
      expect(input().props.value).toBe(`${prompt}\n\n`);

      fireEvent.changeText(input(), 'Rain is expected.');
      fireEvent.press(view.getByText(label));
      fireEvent.press(view.getByText(label));
      expect(input().props.value).toBe(`${prompt}\n\nRain is expected.`);
      expect(mockSend).not.toHaveBeenCalled();

      await act(async () => fireEvent.press(view.getByTestId('send-button')));
      expect(mockSend).toHaveBeenCalledWith(
        {text: `${prompt}\n\nRain is expected.`, type: 'text'},
        {localChatOnly: true},
      );
    } finally {
      readDraft.mockReset().mockReturnValue('');
      saveDraft.mockReset();
    }
  },
);

it('replaces one preset with another above the same text', () => {
  const copy = l10n.en.promptPresets;
  const first = applyPreset(copy, copy.summarizePrompt, 'Rain is expected.');
  expect(applyPreset(copy, copy.translatePrompt, first)).toBe(
    'Translate this text into English:\n\nRain is expected.',
  );
});

it('recognizes imported uncensored models without matching ordinary names', () => {
  expect(isUncensoredModel({...testModel, name: 'LFM3 1.7B Uncensored'})).toBe(
    true,
  );
  expect(
    isUncensoredModel({...testModel, filename: 'model-abliterated-Q4.gguf'}),
  ).toBe(true);
  expect(isUncensoredModel({...testModel, name: 'Censored'})).toBe(false);
});

it('cycles through 9 short, tappable starters for a curated uncensored model', async () => {
  runInAction(() => {
    const model = {...testModel, id: RECOMMENDED_DEFAULT_MODELS[2].id};
    modelStore.models = [model];
    modelStore.activeModelId = model.id;
  });
  const view = renderChat();
  const seen = new Set<string>();
  for (let group = 0; group < 3; group++) {
    expect(view.queryByText('Explain how tides work')).toBeNull();
    const buttons = view.getAllByTestId(/^suggested-prompt-chip-/);
    expect(buttons).toHaveLength(3);
    for (const button of buttons) {
      await act(async () => fireEvent.press(button));
      const [{text}, options] =
        mockSend.mock.calls[mockSend.mock.calls.length - 1];
      const label = view.getByText(text);
      expect(label.props.numberOfLines).toBe(1);
      expect(label.props.adjustsFontSizeToFit).toBe(true);
      expect(options).toEqual({localChatOnly: true});
      expect(text.split(/\s+/).length).toBeLessThanOrEqual(7);
      seen.add(text);
    }
    fireEvent.press(view.getByLabelText('New chat'));
  }
  expect(seen.size).toBe(9);
});

it('opens local models by tapping the model name and starts a new conversation', async () => {
  const view = renderChat();
  fireEvent.press(view.getByLabelText('New chat'));
  expect(chatSessionStore.resetActiveSession).toHaveBeenCalledTimes(1);
  fireEvent.press(view.getByLabelText('Switch model, Local model'));
  await waitFor(() =>
    expect(view.getByText('Choose a downloaded model')).toBeTruthy(),
  );
});

it('starts microphone capture in the composer when dictation is ready', () => {
  const view = renderChat();
  fireEvent.press(view.getByTestId('mic-button'));
  expect(mockStartMic).toHaveBeenCalledTimes(1);
});

it('keeps a typed draft with its own chat and sends its trimmed text once', async () => {
  const drafts = observable.map<string, string>();
  const readDraft = jest.mocked(chatSessionStore.getDraft);
  const saveDraft = jest.mocked(chatSessionStore.saveDraft);
  readDraft.mockImplementation(id => drafts.get(id) ?? '');
  saveDraft.mockImplementation((id, text) => {
    runInAction(() => {
      drafts.set(id, text);
    });
  });
  try {
    const view = renderChat();
    fireEvent.changeText(
      view.getByLabelText('Message input'),
      'What causes tides? ',
    );
    expect(view.getByLabelText('Message input').props.value).toBe(
      'What causes tides? ',
    );
    await act(async () => {
      fireEvent.press(view.getByLabelText('Send message'));
    });
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend).toHaveBeenCalledWith(
      {text: 'What causes tides?', type: 'text'},
      {localChatOnly: true},
    );
    expect(view.getByLabelText('Message input').props.value).toBe('');
  } finally {
    readDraft.mockReset().mockReturnValue('');
    saveDraft.mockReset();
  }
});

it('keeps the composer usable after a full reply without sending the reader away', () => {
  runInAction(() => {
    chatSessionStore.lastCompletionResult = {
      contextFull: true,
      isRemote: false,
    };
  });
  const draft = jest.mocked(chatSessionStore.getDraft);
  draft.mockReturnValue('Continue here');
  try {
    const view = renderChat();
    expect(view.queryByText(/start a new chat|model.s limit/i)).toBeNull();
    expect(
      view.getByTestId('send-button').props.accessibilityState?.disabled,
    ).not.toBe(true);
  } finally {
    draft.mockReturnValue('');
    runInAction(() => {
      chatSessionStore.lastCompletionResult = undefined;
    });
  }
});

describe('short conversation layout', () => {
  const messages: MessageType.Any[] = [
    {id: 'reply', author: assistant, type: 'text', text: 'Paris.'},
    {id: 'question', author: user, type: 'text', text: 'Which city?'},
  ];
  let saved: jest.SpyInstance;

  beforeEach(() => {
    saved = jest
      .spyOn(chatSessionStore, 'currentSessionMessages', 'get')
      .mockReturnValue(messages);
  });
  afterEach(() => {
    mockWindow.mockReturnValue({
      width: 360,
      height: 780,
      scale: 1,
      fontScale: 1,
    });
    saved.mockRestore();
  });

  it('reads the saved reply and sends typed text while a local model is loading', async () => {
    runInAction(() => {
      modelStore.engine = undefined;
      modelStore.activeModelId = undefined;
      modelStore.isContextLoading = true;
      modelStore.loadingModel = testModel;
    });
    const readDraft = jest.mocked(chatSessionStore.getDraft);
    readDraft.mockReturnValue('Next question');
    const view = renderChat();
    try {
      expect(view.getByText('Paris.')).toBeTruthy();
      expect(Boolean(view.queryByTestId('model-start'))).toBe(false);
      fireEvent.changeText(
        view.getByLabelText('Message input'),
        'Next question',
      );
      expect(chatSessionStore.saveDraft).toHaveBeenCalledWith(
        expect.any(String),
        'Next question',
      );
      await act(async () =>
        fireEvent.press(view.getByLabelText('Send message')),
      );
      expect(mockSend).toHaveBeenCalledWith(
        {type: 'text', text: 'Next question'},
        {localChatOnly: true},
      );
    } finally {
      view.unmount();
      readDraft.mockReturnValue('');
      runInAction(() => {
        modelStore.isContextLoading = false;
        modelStore.loadingModel = undefined;
      });
    }
  });

  it.each([true, false])(
    'offers the original question again after an interruption (reply saved: %s)',
    async hasReply => {
      const [answer, question] = messages;
      saved.mockReturnValue(
        hasReply
          ? [
              {
                ...answer,
                type: 'assistant_turn',
                steps: [{content: 'Par'}],
                metadata: {interrupted: true},
              },
              question,
            ]
          : [question],
      );
      const view = renderChat();
      if (hasReply) {
        expect(view.getByText('Par')).toBeTruthy();
        expect(view.getByText('Interrupted')).toBeTruthy();
      }
      await act(async () =>
        fireEvent.press(view.getByRole('button', {name: 'Try again'})),
      );
      expect(mockSend).toHaveBeenCalledWith(
        {type: 'text', text: 'Which city?'},
        {localChatOnly: true},
      );
    },
  );

  it.each([
    [360, 780, true, false],
    [1536, 960, true, true],
    [2560, 1440, true, true],
    // A saved chat that waits for its model keeps the reconnect layout.
    [1536, 960, false, false],
  ])(
    'at %i × %i with a ready model %s keeps the composer beside the messages: %s',
    (width, height, ready, compact) => {
      mockWindow.mockReturnValue({width, height, scale: 1, fontScale: 1});
      if (!ready) {
        runInAction(() => {
          modelStore.engine = undefined;
        });
      }
      const view = renderChat();
      expect(view.UNSAFE_getByType(Conversation).props.compactHeight).toBe(
        compact,
      );
      expect(Boolean(view.queryByTestId('chat-input'))).toBe(ready);
      expect(Boolean(view.queryByTestId('model-start'))).toBe(!ready);
    },
  );
});

describe('asking documents', () => {
  const store = jest.mocked(documentStore);
  const bike = {id: 'bike', title: 'Handbook'} as StoredDocument;
  const room = {maxTokens: 1000, countTokens: async () => 1};
  let messages: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    runInAction(() => {
      store.searchable = [bike];
      store.asked = [];
    });
    messages = jest
      .spyOn(chatSessionStore, 'currentSessionMessages', 'get')
      .mockReturnValue([]);
    store.setAsking.mockImplementation(value =>
      runInAction(() => {
        store.asked = value ? [bike] : [];
      }),
    );
  });
  afterEach(() => {
    messages.mockRestore();
    runInAction(() => {
      store.searchable = [];
      store.asked = [];
    });
  });

  it.each([
    ['new chat', true],
    ['new chat', false],
    ['models', true],
    ['models', false],
    ['stay', true],
    ['stay', false],
  ] as const)(
    'finishes the first document lookup after choosing %s with ready files %s',
    async (choice, ready) => {
      let finish!: () => void;
      const pending = new Promise<void>(resolve => {
        finish = resolve;
      });
      runInAction(() => {
        store.searchable = [];
        store.isLoaded = false;
        store.searchModelState = 'checking';
      });
      store.open.mockImplementationOnce(async () => {
        await pending;
        runInAction(() => {
          store.isLoaded = true;
          store.searchModelState = 'ready';
          store.searchable = ready ? [bike] : [];
        });
      });
      const view = renderChat();
      fireEvent.press(view.getByTestId('documents-ask'));
      expect(store.open).toHaveBeenCalledTimes(1);
      if (choice === 'new chat') {
        fireEvent.press(view.getByLabelText('New chat'));
        expect(store.setAsking).toHaveBeenCalledWith(null);
      } else if (choice === 'models') {
        fireEvent.press(view.getByLabelText('Switch model, Local model'));
        expect(await view.findByText('Choose a downloaded model')).toBeTruthy();
      }
      await act(async () => {
        finish();
        await pending;
      });
      const shouldAsk = choice === 'stay' && ready;
      expect(
        store.setAsking.mock.calls.some(([value]) => value === 'all'),
      ).toBe(shouldAsk);
      expect(!!view.queryByText('Imported files')).toBe(
        choice === 'stay' && !ready,
      );
      expect(!!view.queryByText('Choose a downloaded model')).toBe(
        choice === 'models',
      );
      expect(!!view.queryByTestId('asked-documents')).toBe(shouldAsk);
    },
  );

  it.each(['current', 'replaced', 'another chat'])(
    'shows a document lookup error only for the original request (%s)',
    async choice => {
      let fail!: (error: Error) => void;
      const pending = new Promise<void>((_, reject) => {
        fail = reject;
      });
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      const original = chatSessionStore.activeSessionId;
      const initial = store.isLoaded;
      try {
        runInAction(() => {
          store.isLoaded = false;
        });
        store.open.mockReturnValueOnce(pending);
        const view = renderChat();
        fireEvent.press(view.getByTestId('documents-ask'));
        expect(store.open).toHaveBeenCalledTimes(1);
        if (choice === 'replaced') {
          await act(async () =>
            fireEvent.press(view.getByTestId('documents-ask')),
          );
          expect(store.setAsking).toHaveBeenCalledWith('all');
        }
        if (choice === 'another chat') {
          act(() => {
            runInAction(() => {
              chatSessionStore.activeSessionId = 'other';
            });
          });
        }
        await act(async () => {
          fail(new Error('Unable to open documents'));
          await pending.catch(() => undefined);
        });
        expect(alert).toHaveBeenCalledTimes(choice === 'current' ? 1 : 0);
      } finally {
        alert.mockRestore();
        runInAction(() => {
          store.isLoaded = initial;
          chatSessionStore.activeSessionId = original;
        });
      }
    },
  );

  const sendOne = async () => {
    const view = renderChat();
    await act(async () => fireEvent.press(view.getByTestId('documents-ask')));
    expect(view.getByText('Your question goes to Handbook')).toBeTruthy();
    await act(async () =>
      fireEvent.press(view.getByText('Explain how tides work')),
    );
    return {view, prepare: mockSend.mock.calls[0][1].preparePrompt};
  };

  it('sends the next question with the parts of the documents until it is ended', async () => {
    const {view, prepare} = await sendOne();
    const sources = [{index: 1}];
    store.prepareQuestion.mockResolvedValue({
      text: 'Excerpts',
      sources,
      skipped: 0,
    } as never);
    expect(await prepare(room)).toEqual({
      text: 'Excerpts',
      metadata: {sources},
    });
    expect(store.prepareQuestion).toHaveBeenCalledWith(
      'Explain how tides work',
      [bike],
      room,
    );

    fireEvent.press(view.getByTestId('documents-ask-end'));
    expect(view.queryByTestId('asked-documents')).toBeNull();
    await act(async () =>
      fireEvent.press(view.getByText('Explain how tides work')),
    );
    expect(mockSend.mock.calls[1][1]).toEqual({localChatOnly: true});
  });

  it('says in the chat why the documents gave no answer', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const {prepare} = await sendOne();
    store.prepareQuestion.mockRejectedValueOnce(
      new DocumentQuestionError('noRoom'),
    );
    expect((await prepare(room)).notice).toMatch(/too little room/);
    store.prepareQuestion.mockRejectedValueOnce(new Error('native'));
    expect((await prepare(room)).notice).toBe(
      'Could not search your documents. Try again.',
    );
  });

  it('leads to the Documents page when none is ready', async () => {
    runInAction(() => {
      store.searchable = [];
    });
    const view = renderChat();
    await act(async () => fireEvent.press(view.getByTestId('documents-ask')));
    expect(store.setAsking).not.toHaveBeenCalled();
    await waitFor(() => expect(view.getByText('Imported files')).toBeTruthy());
  });

  it('opens the cited page from an answer', async () => {
    const place = {page: 4, charStart: 5, charEnd: 25};
    messages.mockReturnValue([
      {
        id: 'answer',
        author: assistant,
        type: 'assistant_turn',
        steps: [{content: '230 kg [1]'}],
        metadata: {
          sources: [{index: 1, docId: 'bike', title: 'Handbook', ...place}],
        },
      },
    ]);
    const view = renderChat();
    fireEvent.press(view.getByTestId('answer-source-1'));
    await waitFor(() =>
      expect(
        view.getByText(JSON.stringify({id: 'bike', ...place})),
      ).toBeTruthy(),
    );
  });
});

it('says that a chat could not be read, and reads it again on request', () => {
  const store = chatSessionStore as unknown as {
    currentSessionUnreadable: boolean;
  };
  const messages = jest
    .spyOn(chatSessionStore, 'currentSessionMessages', 'get')
    .mockReturnValue([]);
  store.currentSessionUnreadable = true;
  try {
    const view = renderChat();
    expect(view.getByText(/This chat could not be read/)).toBeTruthy();
    expect(view.queryByText('Welcome to Mimir')).toBeNull();
    // A question sent here would be answered without the saved messages.
    expect(view.queryByTestId('chat-input')).toBeNull();
    fireEvent.press(view.getByText('Try again'));
    expect(chatSessionStore.setActiveSession).toHaveBeenCalledWith(
      chatSessionStore.activeSessionId,
    );
  } finally {
    store.currentSessionUnreadable = false;
    messages.mockRestore();
  }
});

it('keeps the saved question and partial answer while a retry is pending', async () => {
  const messages = jest
    .spyOn(chatSessionStore, 'currentSessionMessages', 'get')
    .mockReturnValue([
      {
        id: 'cut',
        author: assistant,
        type: 'assistant_turn',
        steps: [{content: 'Par', partial: true}],
      },
      {id: 'asked', author: user, type: 'text', text: 'Which city?'},
    ]);
  try {
    const view = renderChat();
    let finish!: () => void;
    mockSend.mockImplementationOnce(
      () => new Promise<void>(resolve => (finish = resolve)),
    );
    await act(async () => {
      fireEvent.press(view.getByTestId('answer-retry'));
    });
    expect(chatSessionStore.removeMessagesFromId).not.toHaveBeenCalled();
    expect(view.getAllByText('Which city?')).toHaveLength(1);
    expect(view.getByText('Par')).toBeTruthy();
    await act(async () => finish());
    expect(mockSend).toHaveBeenLastCalledWith(
      {type: 'text', text: 'Which city?'},
      {localChatOnly: true},
    );
  } finally {
    messages.mockRestore();
  }
});

describe('editing the last question', () => {
  const copy = l10n.en.editQuestion;
  const question: MessageType.Text = {
    id: 'second',
    author: user,
    type: 'text',
    text: 'Which city?',
  };
  const saved: MessageType.Any[] = [
    {id: 'reply-2', author: assistant, type: 'text', text: 'Paris.'},
    question,
    {id: 'reply-1', author: assistant, type: 'text', text: 'Hi there.'},
    {id: 'first', author: user, type: 'text', text: 'Hello'},
  ];
  const chat = observable.box<MessageType.Any[]>([], {deep: false});
  const drafts = observable.map<string, string>();
  const remove = jest.mocked(chatSessionStore.removeMessagesFromId);
  const input = (view: ReturnType<typeof renderChat>) =>
    view.getByTestId('chat-input').props.value;
  const press = (view: ReturnType<typeof renderChat>, id: string) =>
    act(async () => {
      fireEvent.press(view.getByTestId(id));
    });
  let spy: jest.SpyInstance;

  beforeEach(() => {
    runInAction(() => {
      chat.set(saved);
      drafts.clear();
      drafts.set('session-1', 'Not sent yet');
      chatSessionStore.activeSessionId = 'session-1';
    });
    mockSend.mockClear();
    jest.mocked(chatSessionStore.restoreUnsentText).mockClear();
    spy = jest
      .spyOn(chatSessionStore, 'currentSessionMessages', 'get')
      .mockImplementation(() => chat.get());
    jest
      .mocked(chatSessionStore.getDraft)
      .mockImplementation(id => drafts.get(id) ?? '');
    jest.mocked(chatSessionStore.saveDraft).mockImplementation((id, text) => {
      runInAction(() => {
        drafts.set(id, text);
      });
    });
    remove.mockReset().mockImplementation(async id => {
      runInAction(() => {
        const all = chat.get();
        chat.set(all.slice(all.findIndex(m => m.id === id) + 1));
      });
    });
  });
  afterEach(() => {
    spy.mockRestore();
    remove.mockReset();
    jest.mocked(chatSessionStore.getDraft).mockReset().mockReturnValue('');
    jest.mocked(chatSessionStore.saveDraft).mockReset();
    runInAction(() => {
      chatSessionStore.activeSessionId = 'session-1';
    });
  });

  it('replaces the question and its answer, and keeps the unsent draft', async () => {
    const view = renderChat();
    expect(view.getAllByTestId('edit-question')).toHaveLength(1);
    await press(view, 'edit-question');
    expect(input(view)).toBe('Which city?');
    expect(view.getByText(copy.notice)).toBeTruthy();
    expect(view.getByText('Paris.')).toBeTruthy();

    fireEvent.changeText(view.getByTestId('chat-input'), 'Which country? ');
    expect(remove).not.toHaveBeenCalled();
    mockSend.mockImplementationOnce(async () => {
      expect(chat.get().map(m => m.id)).toEqual(['reply-1', 'first']);
    });
    await press(view, 'send-button');

    expect(remove).toHaveBeenCalledWith('second', true);
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend).toHaveBeenCalledWith(
      {type: 'text', text: 'Which country?'},
      {localChatOnly: true},
    );
    expect(view.queryByText(copy.notice)).toBeNull();
    expect(input(view)).toBe('Not sent yet');
  });

  it('changes nothing when the edit is cancelled', async () => {
    const view = renderChat();
    await press(view, 'edit-question');
    fireEvent.changeText(view.getByTestId('chat-input'), 'Which country?');
    await press(view, 'edit-question-cancel');
    expect(input(view)).toBe('Not sent yet');
    expect(view.getByText('Paris.')).toBeTruthy();
    expect(remove).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('keeps the edited text when the old answer cannot be removed', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    remove.mockRejectedValueOnce(new Error('disk full'));
    const view = renderChat();
    await press(view, 'edit-question');
    fireEvent.changeText(view.getByTestId('chat-input'), 'Which country?');
    await press(view, 'send-button');
    expect(alert).toHaveBeenCalledWith(copy.failedTitle, copy.failed);
    expect(mockSend).not.toHaveBeenCalled();
    expect(input(view)).toBe('Which country?');

    await press(view, 'send-button');
    expect(mockSend).toHaveBeenCalledTimes(1);
    alert.mockRestore();
  });

  it('shows below the header how full the chat is, once it is measured', () => {
    const view = renderChat();
    expect(view.queryByTestId('context-bar')).toBeNull();
    act(() => {
      runInAction(() => {
        const [answer, ...older] = chat.get();
        chat.set([
          {...answer, metadata: {completionResult: {used: 512}}},
          ...older,
        ]);
      });
    });
    expect(view.getByTestId('context-bar')).toBeTruthy();
  });

  it('does not send the edit to another chat opened meanwhile', async () => {
    let finish!: () => void;
    remove.mockImplementationOnce(
      () => new Promise<void>(resolve => (finish = resolve)),
    );
    const view = renderChat();
    await press(view, 'edit-question');
    await press(view, 'send-button');
    await act(async () => {
      runInAction(() => {
        chatSessionStore.activeSessionId = 'session-2';
      });
      finish();
    });
    expect(mockSend).not.toHaveBeenCalled();
    expect(chatSessionStore.restoreUnsentText).toHaveBeenCalledWith(
      'session-1',
      'Which city?',
    );
  });

  it('keeps the old answer until the model is ready', async () => {
    const view = renderChat();
    await press(view, 'edit-question');
    act(() => {
      runInAction(() => {
        modelStore.isContextLoading = true;
        modelStore.loadingModel = testModel;
      });
    });
    await press(view, 'send-button');
    expect(remove).not.toHaveBeenCalled();
    act(() => {
      runInAction(() => {
        modelStore.isContextLoading = false;
        modelStore.loadingModel = undefined;
      });
    });
    await press(view, 'send-button');
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['damaged', {metadata: {damaged: true}}],
    ['sent with an image', {imageUris: ['file://photo.jpg']}],
  ])('offers no edit for a question that is %s', (_, extra) => {
    runInAction(() => chat.set([{...question, ...extra}]));
    expect(renderChat().queryByTestId('edit-question')).toBeNull();
  });

  describe('answering it with another model', () => {
    const other = {...modelsList[1], name: 'Other model', isDownloaded: true};
    const select = jest.mocked(modelStore.selectModel);
    const pick = async (view: ReturnType<typeof renderChat>) => {
      await press(view, 'answer-with');
      await press(view, `answer-with-${other.id}`);
    };

    beforeEach(() => {
      runInAction(() => {
        modelStore.models = [testModel, other];
      });
      select.mockReset().mockImplementation(async model => {
        runInAction(() => {
          modelStore.activeModelId = model.id;
        });
      });
    });
    afterEach(() => {
      select.mockReset().mockResolvedValue(undefined);
    });

    it('loads the chosen model, then replaces the last answer', async () => {
      const view = renderChat();
      await press(view, 'answer-with');
      expect(view.queryByTestId(`answer-with-${testModel.id}`)).toBeNull();
      expect(view.getByText(l10n.en.answerWith.hint)).toBeTruthy();
      mockSend.mockImplementationOnce(async () => {
        expect(modelStore.activeModelId).toBe(other.id);
        expect(chat.get().map(m => m.id)).toEqual(['reply-1', 'first']);
      });
      await press(view, `answer-with-${other.id}`);

      expect(select).toHaveBeenCalledWith(
        expect.objectContaining({id: other.id}),
      );
      expect(mockSend).toHaveBeenCalledTimes(1);
      expect(mockSend).toHaveBeenCalledWith(
        {type: 'text', text: 'Which city?'},
        {localChatOnly: true},
      );
      expect(input(view)).toBe('Not sent yet');
    });

    it('keeps the old answer when the model does not load', async () => {
      select.mockRejectedValueOnce(new Error('too large'));
      const view = renderChat();
      await pick(view);
      expect(select).toHaveBeenCalledTimes(1);
      expect(remove).not.toHaveBeenCalled();
      expect(mockSend).not.toHaveBeenCalled();
      expect(view.getByText('Paris.')).toBeTruthy();
      expect(view.getByTestId('answer-with')).toBeTruthy();
    });

    it.each([
      [
        'the user stops it',
        (view: ReturnType<typeof renderChat>) => press(view, 'stop-button'),
      ],
      [
        'another chat is opened',
        async () =>
          act(async () => {
            runInAction(() => {
              chatSessionStore.activeSessionId = 'session-2';
            });
          }),
      ],
    ])('keeps the old answer when %s during the load', async (_, interrupt) => {
      let finish!: () => void;
      select.mockImplementationOnce(
        model =>
          new Promise<void>(resolve => {
            finish = () => {
              runInAction(() => {
                modelStore.activeModelId = model.id;
              });
              resolve();
            };
          }),
      );
      const view = renderChat();
      await pick(view);
      expect(view.getByText('Paris.')).toBeTruthy();
      await interrupt(view);
      await act(async () => finish());
      expect(modelStore.activeModelId).toBe(other.id);
      expect(remove).not.toHaveBeenCalled();
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('is offered only below an answer and with a 2nd model', () => {
      runInAction(() => chat.set(saved.slice(1)));
      expect(renderChat().queryByTestId('answer-with')).toBeNull();
      runInAction(() => {
        chat.set(saved);
        modelStore.models = [testModel];
      });
      expect(renderChat().queryByTestId('answer-with')).toBeNull();
    });
  });
});
