import {AppState, Platform} from 'react-native';
import {runInAction} from 'mobx';
import * as Keychain from 'react-native-keychain';
import {LlamaContext} from 'llama.rn';

import {
  createdServers,
  FakeServer,
} from '../../../__mocks__/external/react-native-tcp-socket';
import {mockModelStore} from '../../../__mocks__/stores/modelStore';
import {LocalCompletionEngine} from '../../api/completionEngines';

jest.mock('buffer', () => jest.requireActual('buffer/'));

jest.mock('../ModelStore', () => ({
  modelStore: require('../../../__mocks__/stores/modelStore').mockModelStore,
}));

const appStateCallsBefore = (AppState.addEventListener as jest.Mock).mock.calls
  .length;
const {localApiServerStore: store} =
  require('../LocalApiServerStore') as typeof import('../LocalApiServerStore');
const appStateListener: (state: string) => void = (
  AppState.addEventListener as jest.Mock
).mock.calls
  .slice(appStateCallsBefore)
  .find(([event]) => event === 'change')[1];

const getPassword = Keychain.getGenericPassword as jest.Mock;

const flush = async () => {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve();
  }
};

const lastServer = (): FakeServer => createdServers[createdServers.length - 1];

const postChat = (key: string, stream = false) => {
  const body = JSON.stringify({
    messages: [{role: 'user', content: 'ping'}],
    stream,
  });
  return (
    'POST /v1/chat/completions HTTP/1.1\r\n' +
    'Host: 127.0.0.1:8080\r\n' +
    `Authorization: Bearer ${key}\r\n` +
    `Content-Length: ${body.length}\r\n\r\n` +
    body
  );
};

const getModels = (key: string) =>
  'GET /v1/models HTTP/1.1\r\n' +
  'Host: 127.0.0.1:8080\r\n' +
  `Authorization: Bearer ${key}\r\n\r\n`;

describe('LocalApiServerStore lifecycle resilience (#26)', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    store.setEnabled(false);
    runInAction(() => {
      store.port = 8080;
      store.lanEnabled = false;
      store.webAppsEnabled = false;
      store.lastError = undefined;
      store.lanAddress = undefined;
    });
    createdServers.length = 0;
    getPassword.mockClear();
    mockModelStore.resetGenerationSlot();
    mockModelStore.engine = undefined;
    runInAction(() => {
      mockModelStore.activeModelId = 'model-a';
    });
  });

  afterEach(() => {
    Platform.OS = originalOS;
    store.setEnabled(false);
  });

  const startWithKey = async (key = 'mimir_lifecycle_key') => {
    getPassword.mockResolvedValueOnce({username: 'apiKey', password: key});
    store.setEnabled(true);
    await flush();
    const server = lastServer();
    server.emitListening();
    return {server, key};
  };

  it('survives Android background and screen-off transitions while keeping requests working', async () => {
    Platform.OS = 'android';
    mockModelStore.engine = new LocalCompletionEngine({
      completion: jest.fn(),
      stopCompletion: jest.fn(),
    } as unknown as LlamaContext);
    const {server, key} = await startWithKey();

    appStateListener('background');
    await flush();
    expect(store.status).toBe('running');

    // Screen off / inactive transition while backgrounded
    appStateListener('inactive');
    appStateListener('active');
    await flush();
    expect(store.status).toBe('running');
    expect(createdServers).toHaveLength(1);

    const socket = server.connect();
    socket.receive(getModels(key));
    await flush();
    expect(socket.output).toMatch(/^HTTP\/1\.1 200 /);
    expect(socket.output).toContain('"id":"model-a"');
  });

  it('returns a clear 503 error when the model is unloaded mid-request', async () => {
    const {server, key} = await startWithKey();
    const context = {
      completion: jest.fn(
        () =>
          new Promise(resolve => {
            context.stopCompletion.mockImplementation(async () =>
              resolve({text: '', content: '', interrupted: true}),
            );
          }),
      ),
      stopCompletion: jest.fn(),
    };
    mockModelStore.engine = new LocalCompletionEngine(
      context as unknown as LlamaContext,
    );

    const inflight = server.connect();
    inflight.receive(postChat(key, false));
    await flush();
    expect(mockModelStore.isGenerationBusy).toBe(true);

    // Simulate model unload mid-request: abort active generation and clear engine/model
    const aborted = mockModelStore.abortActiveGeneration();
    mockModelStore.engine = undefined;
    runInAction(() => {
      mockModelStore.activeModelId = undefined;
    });
    await aborted;
    await flush();

    expect(inflight.output).toMatch(/^HTTP\/1\.1 503 /);
    expect(inflight.output).toContain('"code":"generation_aborted"');

    // Next request sees a clean 503 no_model instead of crashing
    const afterUnload = server.connect();
    afterUnload.receive(postChat(key, false));
    await flush();
    expect(afterUnload.output).toMatch(/^HTTP\/1\.1 503 /);
    expect(afterUnload.output).toContain('"code":"no_model"');
  });

  it('serves the new model cleanly after a mid-session model swap', async () => {
    const {server, key} = await startWithKey();
    const engineA = {
      completion: jest.fn(async () => ({text: 'from-a', content: 'from-a'})),
      stopCompletion: jest.fn(async () => undefined),
    };
    const engineB = {
      completion: jest.fn(async () => ({text: 'from-b', content: 'from-b'})),
      stopCompletion: jest.fn(async () => undefined),
    };
    mockModelStore.engine = new LocalCompletionEngine(
      engineA as unknown as LlamaContext,
    );

    const first = server.connect();
    first.receive(postChat(key, false));
    await flush();
    expect(first.output).toContain('"model":"model-a"');
    expect(first.output).toContain('"content":"from-a"');

    // Swap to model-b
    mockModelStore.engine = new LocalCompletionEngine(
      engineB as unknown as LlamaContext,
    );
    runInAction(() => {
      mockModelStore.activeModelId = 'model-b';
    });

    const modelsResp = server.connect();
    modelsResp.receive(getModels(key));
    await flush();
    expect(modelsResp.output).toContain('"id":"model-b"');

    const second = server.connect();
    second.receive(postChat(key, false));
    await flush();
    expect(second.output).toContain('"model":"model-b"');
    expect(second.output).toContain('"content":"from-b"');
  });

  it('recovers cleanly on foreground after the OS closes the socket (simulated kill/restart)', async () => {
    const {server, key} = await startWithKey();
    server.emit('close');
    expect(store.status).toBe('failed');
    expect(store.lastError).toBe('stopped_listening');

    // Returning to foreground restarts the listener and keeps the persisted key
    getPassword.mockResolvedValueOnce({username: 'apiKey', password: key});
    appStateListener('active');
    await flush();
    expect(createdServers).toHaveLength(2);
    lastServer().emitListening();
    expect(store.status).toBe('running');

    const probe = lastServer().connect();
    probe.receive(getModels(key));
    await flush();
    expect(probe.output).toMatch(/^HTTP\/1\.1 200 /);
  });
});
