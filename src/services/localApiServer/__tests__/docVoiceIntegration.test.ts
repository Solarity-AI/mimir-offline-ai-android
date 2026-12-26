import * as RNFS from '@dr.pogodin/react-native-fs';
import AudioRecord from '@fugood/react-native-audio-pcm-stream';
import {act, renderHook, waitFor} from '@testing-library/react-native';
import {fromByteArray} from 'base64-js';
import {initLlama, LlamaContext} from 'llama.rn';
import {runInAction} from 'mobx';
import * as Keychain from 'react-native-keychain';

import {
  createdServers,
  type FakeSocket,
} from '../../../../__mocks__/external/react-native-tcp-socket';
import {textMessage} from '../../../../jest/fixtures';
import {chunksOf, speechPcm} from '../../../../jest/fixtures/asr';
import {sessionFixtures} from '../../../../jest/fixtures/chatSessions';
import {
  mockLlamaContextParams,
  modelsList,
} from '../../../../jest/fixtures/models';
import {LocalCompletionEngine} from '../../../api/completionEngines';
import {useChatSession} from '../../../hooks/useChatSession';
import {useVoiceCapture} from '../../../hooks/useVoiceCapture';
import NativeDocumentText from '../../../specs/NativeDocumentText';
import {asrStore, chatSessionStore, modelStore} from '../../../store';
import {documentStore} from '../../../store/DocumentStore';
import * as micPermission from '../../../utils/asrMicPermission';
import {whisperAsrEngine} from '../../asr';
import {documentIndexer} from '../../rag';
import {citationsIn, type AnswerSource} from '../../rag/cite';
import {EMBEDDING_MODEL_CANDIDATES} from '../../rag/embed';
import {getSearchModel} from '../../rag/searchModel';
import {MAX_ADMITTED_REQUESTS, QUEUE_RETRY_AFTER_SECONDS} from '../connection';

jest.mock('buffer', () => jest.requireActual('buffer/'));

// The real database, see `DocumentRepository.test.ts`.
jest.mock('@nozbe/watermelondb', () => ({
  ...jest.requireActual('../../../../node_modules/@nozbe/./watermelondb'),
  ...jest.requireActual(
    '../../../../node_modules/@nozbe/./watermelondb/decorators',
  ),
}));
jest.mock('../../../database', () =>
  jest.requireActual('../../../../jest/realDatabase'),
);

// The real server, on the same model as the chat.
jest.mock('../../../store/ModelStore', () => ({
  modelStore: require('../../../../__mocks__/stores/modelStore').mockModelStore,
}));

// The Kotlin side: the text of a PDF, and the file with the vectors.
jest.mock('../../../specs/NativeDocumentText', () => ({
  __esModule: true,
  default: {extractPages: jest.fn()},
}));
jest.mock('../../../specs/NativeVectorIndex', () => {
  const files = new Map<string, {dim: number; values: number[]}>();
  return {
    __esModule: true,
    default: {
      writeIndex: async (docId: string, dim: number, values: number[]) => {
        files.set(docId, {dim, values});
      },
      deleteIndex: async (docId: string) => files.delete(docId),
      search: async (docIds: string[], query: number[], topK: number) =>
        docIds
          .flatMap(docId => {
            const {dim, values} = files.get(docId)!;
            return Array.from({length: values.length / dim}, (_, index) => ({
              docId,
              index,
              score: query.reduce(
                (sum, q, i) => sum + q * values[index * dim + i],
                0,
              ),
            }));
          })
          .sort((a, b) => b.score - a.score)
          .slice(0, topK),
    },
  };
});

const {localApiServerStore: server} =
  require('../../../store/LocalApiServerStore') as typeof import('../../../store/LocalApiServerStore');
const database = jest.requireMock('../../../database').getDocumentsDatabase();

const API_KEY = 'mimir_integration_key';
const PUMP = 'The green pump needs new oil every 740 hours.';
const CONTRACT = 'The contract ends in June.';
const FILES: Record<string, string[]> = {
  'Workshop.pdf': ['The shop opens at 9.', PUMP, 'The filter is for the car.'],
  'Papers.pdf': ['The rent is 900 dollars.', '', CONTRACT],
};
/** What the search model knows: 1 number of a vector for each word. */
const TOPICS = ['pump', 'filter', 'rent', 'contract'];
const PUMP_QUESTION = 'How often does the green pump need new oil?';

const nextTick = () => new Promise(resolve => setImmediate(resolve));

interface Call {
  /** The text of the last message: the question with its excerpts. */
  asked: string;
  params: any;
  write(text: string): void;
  finish(text: string): void;
}

/** What the chat model was asked. The test finishes each answer. */
let calls: Call[];
/** Rows of the chat in the order they were added. */
let rows: any[];
/** Holds the search model back until the test lets it go. */
let searchModelHeld: Promise<void> | undefined;
let ids: Record<string, string>;

function fakeChatModel() {
  const context = new LlamaContext(mockLlamaContextParams);
  let busy = false;
  context.completion = jest.fn((params: any, onToken?: (data: any) => void) => {
    // Like the real engine, which refuses a 2nd call.
    if (busy) {
      return Promise.reject(new Error('Context is busy'));
    }
    busy = true;
    return new Promise(resolve => {
      const {messages} = params;
      calls.push({
        params,
        asked: messages[messages.length - 1].content,
        write: text => onToken?.({token: text, content: text}),
        finish: text => {
          busy = false;
          resolve({text, content: text, stopped_eos: true});
        },
      });
    });
  }) as any;
  context.stopCompletion = jest.fn(async () => {}) as any;
  modelStore.context = context;
  modelStore.engine = new LocalCompletionEngine(context);
}

function fakeSearchModel() {
  jest.mocked(initLlama).mockImplementation(
    async () =>
      ({
        tokenize: async (text: string) => ({tokens: text.split(/\s+/)}),
        embedding: async (text: string) => {
          await searchModelHeld;
          const words = text.toLowerCase();
          return {
            embedding: [
              ...TOPICS.map(topic => words.split(topic).length - 1),
              0.01,
            ],
          };
        },
        release: async () => {},
      }) as any,
  );
}

async function importDocuments() {
  const copied: Record<string, string[]> = {};
  jest.mocked(RNFS.copyFile).mockImplementation(async (from, to) => {
    copied[to] = FILES[from];
  });
  jest.mocked(RNFS.moveFile).mockImplementation(async (from, to) => {
    copied[to] = copied[from];
  });
  jest
    .mocked(NativeDocumentText!.extractPages)
    .mockImplementation(async path =>
      copied[path].map((text, i) => ({page: i + 1, text})),
    );
  ids = {};
  for (const name of Object.keys(FILES)) {
    const document = await documentIndexer.importDocument(
      {uri: name, name, mimeType: 'application/pdf'},
      getSearchModel(),
    );
    ids[name] = document!.id;
  }
  jest.mocked(RNFS.exists).mockResolvedValue(true);
  await documentStore.open();
  documentStore.setAsking('all');
}

async function startServer() {
  jest
    .mocked(Keychain.getGenericPassword)
    .mockResolvedValueOnce({username: 'apiKey', password: API_KEY} as any);
  server.setEnabled(true);
  await nextTick();
  const listener = createdServers[createdServers.length - 1];
  listener.emitListening();
  return (content: string): FakeSocket => {
    const socket = listener.connect();
    const body = JSON.stringify({messages: [{role: 'user', content}]});
    socket.receive(
      'POST /v1/chat/completions HTTP/1.1\r\n' +
        'Host: 127.0.0.1:8080\r\n' +
        `Authorization: Bearer ${API_KEY}\r\n` +
        `Content-Length: ${body.length}\r\n\r\n${body}`,
    );
    return socket;
  };
}

const statusOf = ({output}: FakeSocket) => Number(output.split(' ')[1]);
const answerOf = ({output}: FakeSocket) =>
  JSON.parse(output.slice(output.indexOf('{'))).choices[0].message.content;

/** Sends a typed or spoken question about both documents, like `Chat.tsx`. */
const askInChat = (text: string) => {
  const documents = documentStore.asked;
  return chat.current.handleSendPress(
    {type: 'text', text},
    {
      localChatOnly: true,
      preparePrompt: async room => {
        const {text: prompt, sources} = await documentStore.prepareQuestion(
          text,
          documents,
          room,
        );
        return {text: prompt, metadata: {sources}};
      },
    },
  );
};

/** The number that the prompt gives to this text of a document. */
const numberOf = (text: string, {asked}: Call) =>
  Number(new RegExp(`\\[(\\d+)\\] [^\\n]*\\n${text}`).exec(asked)?.[1]);

const answerRow = () => rows.find(({type}) => type === 'assistant_turn');
/** Everything the hook wrote into the answer on the screen. */
const written = () =>
  JSON.stringify([
    jest.mocked(chatSessionStore.updateActiveStepStreaming).mock.calls,
    jest.mocked(chatSessionStore.finalizeActiveStep).mock.calls,
  ]);
const cited = (answer: string): AnswerSource[] =>
  citationsIn(answer, answerRow().metadata.sources);
/** What the chat keeps of a source: its place, without the text. */
const sourceAt = (name: string, page: number, call: Call): AnswerSource => {
  const text = FILES[name][page - 1];
  return {
    index: numberOf(text, call),
    docId: ids[name],
    title: name.replace('.pdf', ''),
    page,
    pageCount: FILES[name].length,
    charStart: 0,
    charEnd: text.length,
  };
};

let post: Awaited<ReturnType<typeof startServer>>;
let chat: {current: ReturnType<typeof useChatSession>};

beforeEach(async () => {
  jest.clearAllMocks();
  calls = [];
  rows = [];
  searchModelHeld = undefined;
  (modelStore as any).resetGenerationSlot();
  chatSessionStore.sessions = [
    {...sessionFixtures[0], id: 'chat', messages: []},
  ] as any;
  chatSessionStore.activeSessionId = 'chat';
  const add = async (row: any) => {
    row.id = `row-${rows.length}`;
    rows.push(row);
  };
  jest
    .mocked(chatSessionStore.addMessageToCurrentSession)
    .mockImplementation(add);
  jest
    .mocked(chatSessionStore.addMessageToSession)
    .mockImplementation((_sessionId, row) => add(row));
  runInAction(() => {
    modelStore.models = [modelsList[0]] as any;
    modelStore.activeModelId = modelsList[0].id;
    modelStore.activeContextSettings = {n_ctx: 2048} as any;
  });
  fakeChatModel();
  fakeSearchModel();
  await database.write(() => database.unsafeResetDatabase());
  await importDocuments();
  post = await startServer();
  chat = renderHook(() =>
    useChatSession({current: null}, textMessage.author, {id: 'assistant-1'}),
  ).result;
});

afterEach(() => {
  server.setEnabled(false);
  for (const add of [
    chatSessionStore.addMessageToCurrentSession,
    chatSessionStore.addMessageToSession,
  ]) {
    jest
      .mocked(add as jest.Mock)
      .mockReset()
      .mockResolvedValue(undefined);
  }
});

describe('a request to the local server during an answer about a document', () => {
  it('waits for its turn, and the answer keeps its sources', async () => {
    await act(async () => {
      const sent = askInChat(PUMP_QUESTION);
      await waitFor(() => expect(calls).toHaveLength(1));
      const request = post('Name a color.');
      await nextTick();
      const answer = `Every 740 hours [${numberOf(PUMP, calls[0])}].`;
      calls[0].write(answer);
      await nextTick();
      expect(request.output).toBe('');
      expect(calls).toHaveLength(1);

      calls[0].finish(answer);
      await sent;
      await waitFor(() => expect(calls).toHaveLength(2));
      calls[1].finish('Blue.');
      await waitFor(() => expect(request.ended).toBe(true));

      expect(statusOf(request)).toBe(200);
      expect(answerOf(request)).toBe('Blue.');
      expect(cited(answer)).toEqual([sourceAt('Workshop.pdf', 2, calls[0])]);
    });
    // Neither side sees a word of the other one.
    expect(calls[1].params.messages).toEqual([
      {role: 'user', content: 'Name a color.'},
    ]);
    expect(written()).toContain('Every 740 hours');
    expect(written()).not.toContain('Blue');
  });

  it('waits also while the documents are searched', async () => {
    let letGo!: () => void;
    searchModelHeld = new Promise(resolve => (letGo = resolve));
    await act(async () => {
      const sent = askInChat(PUMP_QUESTION);
      await nextTick();
      const request = post('Name a color.');
      await nextTick();
      expect(documentStore.isSearching).toBe(true);
      expect(calls).toHaveLength(0);

      letGo();
      await waitFor(() => expect(calls).toHaveLength(1));
      expect(calls[0].asked).toContain(PUMP);
      calls[0].finish('Every 740 hours [1].');
      await sent;
      await waitFor(() => expect(calls).toHaveLength(2));
      calls[1].finish('Blue.');
      await waitFor(() => expect(request.ended).toBe(true));
      expect(answerOf(request)).toBe('Blue.');
    });
  });

  it('gets a 429 with Retry-After when the line is full, and the others get their answers', async () => {
    await act(async () => {
      const sent = askInChat(PUMP_QUESTION);
      await waitFor(() => expect(calls).toHaveLength(1));
      const waiting = Array.from({length: MAX_ADMITTED_REQUESTS}, (_, i) =>
        post(`Question ${i}`),
      );
      const refused = post('One too many');
      await waitFor(() => expect(refused.ended).toBe(true));
      expect(statusOf(refused)).toBe(429);
      expect(refused.output).toContain(
        `\r\nRetry-After: ${QUEUE_RETRY_AFTER_SECONDS}\r\n`,
      );
      expect(waiting.map(({output}) => output).join('')).toBe('');

      const answer = `Every 740 hours [${numberOf(PUMP, calls[0])}].`;
      calls[0].finish(answer);
      await sent;
      expect(cited(answer)).toHaveLength(1);
      for (let i = 0; i < waiting.length; i++) {
        await waitFor(() => expect(calls).toHaveLength(i + 2));
        expect(calls[i + 1].asked).toBe(`Question ${i}`);
        calls[i + 1].finish(`Answer ${i}`);
        await waitFor(() => expect(waiting[i].ended).toBe(true));
        expect(answerOf(waiting[i])).toBe(`Answer ${i}`);
      }
    });
    expect(modelStore.isGenerationBusy).toBe(false);
  });
});

it('tells what the search model takes, only while a document is prepared', async () => {
  expect(documentStore.loadedSearchModelBytes()).toBe(0);
  let letGo!: () => void;
  searchModelHeld = new Promise(resolve => (letGo = resolve));
  const imported = documentIndexer.importDocument(
    {uri: 'Papers.pdf', name: 'Papers.pdf', mimeType: 'application/pdf'},
    getSearchModel(),
  );
  await waitFor(() =>
    expect(documentStore.loadedSearchModelBytes()).toBe(
      EMBEDDING_MODEL_CANDIDATES['multilingual-e5-small'].runtimeBytes,
    ),
  );
  letGo();
  await imported;
  expect(documentStore.loadedSearchModelBytes()).toBe(0);
});

describe('a voice question about a document', () => {
  /** Records the speech of the fixture. Whisper hears `text` in it. */
  async function record(
    text: string,
    transcribe: typeof whisperAsrEngine.transcribe = async () => ({
      text,
      language: 'en',
    }),
  ): Promise<jest.Mock> {
    let onAudio!: (chunk: string) => void;
    runInAction(() => {
      asrStore.userASROverride = true;
      asrStore.downloadStates.small = 'ready';
      asrStore.selectedTier = 'small';
      asrStore.captureState = 'idle';
      modelStore.deviceTier = 'flagship';
    });
    jest
      .mocked(asrStore.captureMemoryFit)
      .mockResolvedValue({status: 'fits', neededBytes: 0});
    jest
      .spyOn(micPermission, 'ensureMicPermission')
      .mockResolvedValue('granted');
    jest.spyOn(whisperAsrEngine, 'transcribe').mockImplementation(transcribe);
    jest.spyOn(whisperAsrEngine, 'release').mockResolvedValue(undefined);
    jest.mocked(AudioRecord.on).mockImplementation(((
      _event: string,
      listener: (chunk: string) => void,
    ) => {
      onAudio = listener;
      return {remove: jest.fn()};
    }) as any);

    const onTranscript = jest.fn();
    const {result} = renderHook(() => useVoiceCapture({onTranscript}));
    await act(async () => result.current.start());
    await waitFor(() => expect(asrStore.captureState).toBe('recording'));
    act(() =>
      chunksOf(speechPcm()).forEach(chunk => onAudio(fromByteArray(chunk))),
    );
    await act(async () => result.current.stop());
    return onTranscript;
  }

  async function say(text: string): Promise<string> {
    const onTranscript = await record(text);
    await waitFor(() => expect(onTranscript).toHaveBeenCalled());
    return onTranscript.mock.calls[0][0];
  }

  it('is answered with a source that names the right document and page', async () => {
    const question = await say('When does the contract end?');
    expect(question).toBe('When does the contract end?');
    let answer = '';
    await act(async () => {
      const sent = askInChat(question);
      await waitFor(() => expect(calls).toHaveLength(1));
      answer = `In June [${numberOf(CONTRACT, calls[0])}].`;
      calls[0].finish(answer);
      await sent;
    });
    expect(rows[0].text).toBe(question);
    expect(cited(answer)).toEqual([sourceAt('Papers.pdf', 3, calls[0])]);
    expect(asrStore.captureState).toBe('idle');
    expect(asrStore.waitingForChat).toBe(false);
    expect(AudioRecord.stop).toHaveBeenCalledTimes(1);
    expect(whisperAsrEngine.release).toHaveBeenCalledTimes(1);
    expect(modelStore.isGenerationBusy).toBe(false);
  });

  it('is written down only after the server has answered on the CPU', async () => {
    runInAction(() => {
      (modelStore.context as any).gpu = false;
    });
    const request = post('Name a color.');
    await waitFor(() => expect(calls).toHaveLength(1));

    const onTranscript = await record('When does the contract end?');
    await waitFor(() => expect(asrStore.waitingForChat).toBe(true));
    expect(whisperAsrEngine.transcribe).not.toHaveBeenCalled();
    // The stop button of the chat stays away: the chat has no answer to stop.
    expect(modelStore.inferencing).toBe(false);

    await act(async () => calls[0].finish('Blue.'));
    await waitFor(() => expect(onTranscript).toHaveBeenCalledTimes(1));
    expect(onTranscript.mock.calls[0][0]).toBe('When does the contract end?');
    expect(answerOf(request)).toBe('Blue.');
    expect(asrStore.waitingForChat).toBe(false);
  });

  it('is written down only after the last waiting request is answered', async () => {
    runInAction(() => {
      (modelStore.context as any).gpu = false;
    });
    const first = post('Name a color.');
    await waitFor(() => expect(calls).toHaveLength(1));
    const second = post('Name a fruit.');

    const onTranscript = await record('When does the contract end?');
    await waitFor(() => expect(asrStore.waitingForChat).toBe(true));

    await act(async () => calls[0].finish('Blue.'));
    await waitFor(() => expect(calls).toHaveLength(2));
    await act(nextTick);
    expect(answerOf(first)).toBe('Blue.');
    expect(whisperAsrEngine.transcribe).not.toHaveBeenCalled();
    expect(asrStore.waitingForChat).toBe(true);

    await act(async () => calls[1].finish('Pear.'));
    await waitFor(() => expect(onTranscript).toHaveBeenCalledTimes(1));
    expect(onTranscript.mock.calls[0][0]).toBe('When does the contract end?');
    expect(answerOf(second)).toBe('Pear.');
    expect(asrStore.waitingForChat).toBe(false);
  });

  describe('while whisper writes it down on the CPU', () => {
    let hear: (text: string) => void;
    let onTranscript: jest.Mock;

    beforeEach(async () => {
      runInAction(() => {
        (modelStore.context as any).gpu = false;
      });
      onTranscript = await record(
        '',
        () =>
          new Promise(resolve => {
            hear = text => resolve({text, language: 'en'});
          }),
      );
      await waitFor(() =>
        expect(whisperAsrEngine.transcribe).toHaveBeenCalledTimes(1),
      );
    });

    it('holds back a request until it is written down', async () => {
      const request = post('Name a color.');
      await act(nextTick);
      expect(modelStore.isGenerationBusy).toBe(true);
      expect(calls).toHaveLength(0);

      await act(async () => hear('When does the contract end?'));
      await waitFor(() => expect(calls).toHaveLength(1));
      await waitFor(() => expect(onTranscript).toHaveBeenCalledTimes(1));
      expect(onTranscript.mock.calls[0][0]).toBe('When does the contract end?');
      await act(async () => calls[0].finish('Blue.'));
      await waitFor(() => expect(request.ended).toBe(true));
      expect(answerOf(request)).toBe('Blue.');
      expect(modelStore.isGenerationBusy).toBe(false);
    });

    it('lets go of a held request that is stopped, without an answer', async () => {
      const request = post('Name a color.');
      await act(nextTick);
      expect(calls).toHaveLength(0);

      modelStore.abortActiveGeneration();
      await waitFor(() => expect(request.ended).toBe(true));
      expect(statusOf(request)).toBe(503);
      expect(modelStore.isGenerationBusy).toBe(false);
      await act(async () => hear('When does the contract end?'));
      await waitFor(() => expect(onTranscript).toHaveBeenCalledTimes(1));
      expect(calls).toHaveLength(0);
    });
  });

  it('does not hold back a request when the model runs on the GPU', async () => {
    runInAction(() => {
      (modelStore.context as any).gpu = true;
    });
    let hear!: (text: string) => void;
    const onTranscript = await record(
      '',
      () =>
        new Promise(resolve => {
          hear = text => resolve({text, language: 'en'});
        }),
    );
    const request = post('Name a color.');
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => calls[0].finish('Blue.'));
    await waitFor(() => expect(request.ended).toBe(true));
    expect(onTranscript).not.toHaveBeenCalled();
    await act(async () => hear('When does the contract end?'));
    await waitFor(() => expect(onTranscript).toHaveBeenCalledTimes(1));
  });

  it('waits for a request that the server answers, and keeps its source', async () => {
    const question = await say('When does the contract end?');
    let answer = '';
    await act(async () => {
      const request = post('Name a color.');
      await waitFor(() => expect(calls).toHaveLength(1));
      const sent = askInChat(question);
      await nextTick();
      expect(rows).toEqual([]);

      calls[0].finish('Blue.');
      await waitFor(() => expect(request.ended).toBe(true));
      expect(answerOf(request)).toBe('Blue.');
      await waitFor(() => expect(calls).toHaveLength(2));
      expect(JSON.stringify(calls[1].params)).not.toContain('Name a color.');
      answer = `In June [${numberOf(CONTRACT, calls[1])}].`;
      calls[1].finish(answer);
      await sent;
    });
    expect(cited(answer)).toEqual([sourceAt('Papers.pdf', 3, calls[1])]);
    expect(asrStore.captureState).toBe('idle');
  });
});
