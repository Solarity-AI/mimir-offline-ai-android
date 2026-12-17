import {AppState, Platform} from 'react-native';
import {runInAction} from 'mobx';
import * as Keychain from 'react-native-keychain';
import {makePersistable} from 'mobx-persist-store';
import {LlamaContext} from 'llama.rn';

import {
  createdServers,
  createServer,
  FakeServer,
} from '../../../__mocks__/external/react-native-tcp-socket';
import {mockModelStore} from '../../../__mocks__/stores/modelStore';
import {LocalCompletionEngine} from '../../api/completionEngines';
import NativeHardwareInfo from '../../specs/NativeHardwareInfo';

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

const persistOptions = (makePersistable as jest.Mock).mock.calls.find(
  ([target]) => target === store,
)?.[1];

const getPassword = Keychain.getGenericPassword as jest.Mock;
const getWifiIPv4 = NativeHardwareInfo.getWifiIPv4 as jest.Mock;

const flush = async () => {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
  }
};

const lastServer = (): FakeServer => createdServers[createdServers.length - 1];

const startRunning = async () => {
  store.setEnabled(true);
  await flush();
  lastServer().emitListening();
  return lastServer();
};

const CHAT = (extraHeaders = '') => {
  const body = '{"messages":[{"role":"user","content":"hi"}],"stream":true}';
  return `POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1:8080\r\n${extraHeaders}Content-Length: ${body.length}\r\n\r\n${body}`;
};

describe('LocalApiServerStore', () => {
  it('starts disabled and stopped every launch', () => {
    expect(store.enabled).toBe(false);
    expect(store.status).toBe('stopped');
    expect(store.baseUrl).toBeUndefined();
  });

  it('persists only the port, the LAN switch and the web apps switch', () => {
    expect(persistOptions).toMatchObject({
      name: 'LocalApiServerStore',
      properties: ['port', 'lanEnabled', 'webAppsEnabled'],
    });
  });

  it('starts with web apps off when nothing is stored', () => {
    let fresh!: typeof store;
    jest.isolateModules(() => {
      fresh = require('../LocalApiServerStore').localApiServerStore;
    });
    expect(fresh.webAppsEnabled).toBe(false);
  });

  it('learns whether a key exists from the Keychain at launch', () => {
    expect(store.hasApiKey).toBe(true);
  });

  it('assumes no key at launch when the Keychain read fails', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    let isolated!: typeof store;
    jest.isolateModules(() => {
      require('react-native-keychain').getGenericPassword.mockRejectedValueOnce(
        new Error('locked'),
      );
      isolated = require('../LocalApiServerStore').localApiServerStore;
    });
    await flush();
    expect(isolated.hasApiKey).toBe(false);
    warn.mockRestore();
  });
});

describe('LocalApiServerStore lifecycle', () => {
  const originalOS = Platform.OS;
  let warn: jest.SpyInstance;

  const MODELS = 'GET /v1/models HTTP/1.1\r\nHost: 127.0.0.1:8080\r\n\r\n';

  /** A llama context whose completions the test settles one at a time. */
  const heldContext = () => {
    const settlers: ((value: unknown) => void)[] = [];
    const context = {
      completion: jest.fn(() => new Promise(resolve => settlers.push(resolve))),
      stopCompletion: jest.fn(async () => undefined),
    };
    mockModelStore.engine = new LocalCompletionEngine(
      context as unknown as LlamaContext,
    );
    return {
      context,
      settle: (i: number) => settlers[i]({text: 'ok', content: 'ok'}),
    };
  };

  const startWithAutoKey = async () => {
    getPassword.mockResolvedValueOnce(false);
    const server = await startRunning();
    return {server, key: store.revealedApiKey!};
  };

  beforeAll(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterAll(() => {
    warn.mockRestore();
  });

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
    getWifiIPv4.mockClear();
    mockModelStore.resetGenerationSlot();
    mockModelStore.engine = undefined;
    runInAction(() => {
      mockModelStore.activeModelId = 'model-1';
    });
  });

  afterEach(() => {
    Platform.OS = originalOS;
    runInAction(() => {
      mockModelStore.activeModelId = undefined;
    });
  });

  it('binds loopback by default and shows the loopback URL', async () => {
    store.setEnabled(true);
    expect(store.status).toBe('starting');
    await flush();
    const server = lastServer();
    expect(server.listen).toHaveBeenCalledWith({
      port: 8080,
      host: '127.0.0.1',
    });
    expect(getWifiIPv4).not.toHaveBeenCalled();

    server.emitListening();
    expect(store.status).toBe('running');
    expect(store.baseUrl).toBe('http://127.0.0.1:8080/v1');
    expect(server.options.allowHalfOpen).toBe(true);
  });

  it('binds the Wi-Fi address (not 0.0.0.0) with LAN on and shows the Wi-Fi URL', async () => {
    store.setLanEnabled(true);
    store.setPort(9090);
    const server = await startRunning();
    expect(server.listen).toHaveBeenCalledWith({
      port: 9090,
      host: '192.168.1.23',
    });
    expect(store.bindHost).toBe('192.168.1.23');
    expect(store.baseUrl).toBe('http://192.168.1.23:9090/v1');
  });

  it('binds loopback when LAN is on but not on Wi-Fi', async () => {
    store.setLanEnabled(true);
    getWifiIPv4.mockResolvedValueOnce(null);
    const server = await startRunning();
    expect(server.listen).toHaveBeenCalledWith({
      port: 8080,
      host: '127.0.0.1',
    });
    expect(store.lanAddress).toBeUndefined();
    expect(store.baseUrl).toBe('http://127.0.0.1:8080/v1');
  });

  it('combines LAN Wi-Fi binding with the Allow web apps CORS switch', async () => {
    store.setLanEnabled(true);
    store.setWebAppsEnabled(true);
    const {server, key} = await startWithAutoKey();
    expect(server.listen).toHaveBeenCalledWith({
      port: 8080,
      host: '192.168.1.23',
    });
    const socket = server.connect();
    socket.receive(
      'GET /v1/models HTTP/1.1\r\nHost: 192.168.1.23:8080\r\n' +
        `Authorization: Bearer ${key}\r\n` +
        'Origin: https://app.example\r\n\r\n',
    );
    await flush();
    expect(socket.output).toMatch(/^HTTP\/1\.1 200 /);
    expect(socket.output).toContain('Access-Control-Allow-Origin: *\r\n');
  });

  it.each([
    '169.254.65.85',
    '0.1.2.3',
    '256.1.1.1',
    '127.10.0.1',
    'fe80::1',
    '',
  ])('shows the loopback URL for the unusable address %p', async address => {
    store.setLanEnabled(true);
    getWifiIPv4.mockResolvedValueOnce(address);
    await startRunning();
    expect(store.lanAddress).toBeUndefined();
    expect(store.baseUrl).toBe('http://127.0.0.1:8080/v1');
  });

  it.each([
    '192.168.1.23',
    '10.0.0.7',
    '172.16.0.5',
    '169.255.0.1',
    '10.254.0.1',
    '1.2.3.255',
  ])('shows the network URL for %p', async address => {
    store.setLanEnabled(true);
    getWifiIPv4.mockResolvedValueOnce(address);
    await startRunning();
    expect(store.baseUrl).toBe(`http://${address}:8080/v1`);
  });

  it('drops the network URL when the foreground re-read finds only a link-local address', async () => {
    store.setLanEnabled(true);
    await startRunning();
    expect(store.lanAddress).toBe('192.168.1.23');
    getWifiIPv4.mockResolvedValueOnce('169.254.1.1');
    appStateListener('active');
    await flush();
    expect(store.lanAddress).toBeUndefined();
    expect(store.baseUrl).toBe('http://127.0.0.1:8080/v1');
  });

  it.each([
    ['bind failed: EADDRINUSE (Address already in use)', 'port_in_use'],
    [new Error('Address already in use'), 'port_in_use'],
    ['permission denied', 'listen_failed'],
    [new Error('permission denied'), 'listen_failed'],
    ['', 'listen_failed'],
  ])('maps the native error %p to %s', async (error, kind) => {
    store.setEnabled(true);
    await flush();
    lastServer().emit('error', error);
    expect(store.lastError).toBe(kind);
  });

  it('fails with stopped_listening when a running listener closes', async () => {
    await startRunning();
    lastServer().emit('close');
    expect(store.status).toBe('failed');
    expect(store.lastError).toBe('stopped_listening');
  });

  it('never listens when toggled off before the Keychain read resolves', async () => {
    let resolveKey!: (value: false) => void;
    getPassword.mockImplementationOnce(
      () => new Promise(resolve => (resolveKey = resolve)),
    );
    store.setEnabled(true);
    store.setEnabled(false);
    resolveKey(false);
    await flush();

    expect(createdServers).toHaveLength(0);
    expect(store.status).toBe('stopped');
  });

  it('closes a half-open listener and ignores its late events', async () => {
    store.setEnabled(true);
    await flush();
    const server = lastServer();
    store.setEnabled(false);
    expect(server.close).toHaveBeenCalledTimes(1);

    server.emitListening();
    expect(server.close).toHaveBeenCalledTimes(2);
    server.emitError(new Error('late'));
    expect(store.status).toBe('stopped');
    expect(store.lastError).toBeUndefined();
  });

  it('ignores a second start while starting', async () => {
    store.setEnabled(true);
    store.start();
    await flush();
    expect(createdServers).toHaveLength(1);
  });

  it('ignores events from a listener replaced by a restart', async () => {
    store.setEnabled(true);
    await flush();
    const old = lastServer();
    old.emitError(new Error('first'));
    store.start();
    await flush();
    old.emit('close');
    old.emitError(new Error('stale'));
    expect(store.status).toBe('starting');
    lastServer().emitListening();
    expect(store.status).toBe('running');
  });

  it('refuses config changes unless stopped', async () => {
    await startRunning();
    expect(store.setPort(9000)).toBe(false);
    expect(store.setLanEnabled(true)).toBe(false);
    expect(store.setWebAppsEnabled(true)).toBe(false);
    await expect(store.setApiKey('k')).resolves.toBe(false);
    await expect(store.clearApiKey()).resolves.toBe(false);
    expect(store.port).toBe(8080);
    expect(store.lanEnabled).toBe(false);
    expect(store.webAppsEnabled).toBe(false);
  });

  it.each(['starting', 'failed'] as const)(
    'refuses the web apps switch while %s',
    async status => {
      store.setEnabled(true);
      if (status === 'failed') {
        await flush();
        lastServer().emitError(new Error('EADDRINUSE'));
      }
      expect(store.status).toBe(status);
      expect(store.setWebAppsEnabled(true)).toBe(false);
      expect(store.webAppsEnabled).toBe(false);
    },
  );

  it('serves browser requests by the web apps switch read at start', async () => {
    const browserModels = (key: string) =>
      'GET /v1/models HTTP/1.1\r\nHost: 127.0.0.1:8080\r\n' +
      `Authorization: Bearer ${key}\r\n` +
      'Origin: https://app.example\r\n\r\n';

    let started = await startWithAutoKey();
    let socket = started.server.connect();
    socket.receive(browserModels(started.key));
    await flush();
    expect(socket.output).toMatch(/^HTTP\/1\.1 403 /);
    expect(socket.output).toContain('"code":"web_apps_off"');

    store.setEnabled(false);
    expect(store.setWebAppsEnabled(true)).toBe(true);
    started = await startWithAutoKey();
    socket = started.server.connect();
    socket.receive(browserModels(started.key));
    await flush();
    expect(socket.output).toMatch(/^HTTP\/1\.1 200 /);
    expect(socket.output).toContain('Access-Control-Allow-Origin: *\r\n');
  });

  it('keeps the web apps value its listener started with', async () => {
    const {server, key} = await startWithAutoKey();
    runInAction(() => {
      store.webAppsEnabled = true;
    });
    const socket = server.connect();
    socket.receive(
      'GET /v1/models HTTP/1.1\r\nHost: 127.0.0.1:8080\r\n' +
        `Authorization: Bearer ${key}\r\n` +
        'Origin: https://app.example\r\n\r\n',
    );
    await flush();
    expect(socket.output).toMatch(/^HTTP\/1\.1 403 /);
    expect(socket.output).toContain('"code":"web_apps_off"');
  });

  it.each([1023, 65536, 80.5, NaN])('rejects port %p', port => {
    expect(store.setPort(port)).toBe(false);
    expect(store.port).toBe(8080);
  });

  it.each([1024, 65535])('accepts port %p', port => {
    expect(store.setPort(port)).toBe(true);
    expect(store.port).toBe(port);
  });

  it('stores and clears the key in its own Keychain service', async () => {
    await expect(store.setApiKey('secret')).resolves.toBe(true);
    expect(Keychain.setGenericPassword).toHaveBeenCalledWith(
      'apiKey',
      'secret',
      {service: 'local_api_server_key'},
    );
    expect(store.hasApiKey).toBe(true);

    await expect(store.clearApiKey()).resolves.toBe(true);
    expect(Keychain.resetGenericPassword).toHaveBeenCalledWith({
      service: 'local_api_server_key',
    });
    expect(store.hasApiKey).toBe(false);
  });

  it('restarts a failed listener on foreground while enabled', async () => {
    store.setEnabled(true);
    await flush();
    lastServer().emitError(new Error('gone'));
    appStateListener('active');
    expect(store.status).toBe('starting');
    await flush();
    lastServer().emitListening();
    expect(store.status).toBe('running');
  });

  it('does not start on foreground while disabled', async () => {
    appStateListener('active');
    await flush();
    expect(createdServers).toHaveLength(0);
  });

  it('enables and listens with no purchase gate', async () => {
    store.setEnabled(true);
    await flush();
    expect(store.enabled).toBe(true);
    expect(createdServers).toHaveLength(1);
  });

  describe('returning to the foreground', () => {
    it('restarts a running listener on iOS after a background', async () => {
      Platform.OS = 'ios';
      const first = await startRunning();
      appStateListener('background');
      expect(store.status).toBe('running');

      appStateListener('active');
      expect(first.close).toHaveBeenCalled();
      expect(store.status).toBe('starting');
      await flush();
      expect(createdServers).toHaveLength(2);
      lastServer().emitListening();
      expect(store.status).toBe('running');
    });

    it('does not restart on iOS after only an inactive blip', async () => {
      Platform.OS = 'ios';
      await startRunning();
      appStateListener('inactive');
      appStateListener('active');
      await flush();
      expect(createdServers).toHaveLength(1);
      expect(store.status).toBe('running');
    });

    it('does not restart a running listener on Android', async () => {
      Platform.OS = 'android';
      await startRunning();
      appStateListener('background');
      appStateListener('active');
      await flush();
      expect(createdServers).toHaveLength(1);
      expect(store.status).toBe('running');
    });

    it('starts once on iOS when it returns while starting', async () => {
      Platform.OS = 'ios';
      let resolveKey!: (value: false) => void;
      getPassword.mockImplementationOnce(
        () => new Promise(resolve => (resolveKey = resolve)),
      );
      store.setEnabled(true);
      appStateListener('background');
      appStateListener('active');
      await flush();
      resolveKey(false);
      await flush();

      expect(createdServers).toHaveLength(1);
      lastServer().emitListening();
      expect(store.status).toBe('running');
    });
  });

  it('destroys a connection that arrives for a stopped listener', async () => {
    const server = await startRunning();
    store.setEnabled(false);
    const socket = server.connect();
    expect(socket.destroyed).toBe(true);
  });

  it('never logs the key', async () => {
    const spies = (['log', 'warn', 'error', 'info'] as const).map(level =>
      jest.spyOn(console, level),
    );
    getPassword.mockResolvedValueOnce({username: 'apiKey', password: 'k1'});
    const server = await startRunning();
    const socket = server.connect();
    socket.receive(CHAT('Authorization: Bearer nope\r\n'));
    await flush();
    store.setEnabled(false);

    for (const spy of spies) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain('k1');
      spy.mockRestore();
    }
  });
  it('never listens when toggled off while reading the Wi-Fi address', async () => {
    store.setLanEnabled(true);
    let resolveIp!: (value: string) => void;
    getWifiIPv4.mockImplementationOnce(
      () => new Promise(resolve => (resolveIp = resolve)),
    );
    store.setEnabled(true);
    await flush();
    expect(getWifiIPv4).toHaveBeenCalled();
    store.setEnabled(false);
    resolveIp('192.168.1.23');
    await flush();

    expect(createdServers).toHaveLength(0);
    expect(store.status).toBe('stopped');
    expect(store.lanAddress).toBeUndefined();
  });

  it.each([
    ['error then close', ['error', 'close']],
    ['close then error', ['close', 'error']],
  ])('keeps the bind error when the listener reports %s', async (_, order) => {
    store.setEnabled(true);
    await flush();
    const server = lastServer();
    for (const event of order) {
      if (event === 'error') {
        server.emit(
          'error',
          'bind failed: EADDRINUSE (Address already in use)',
        );
      } else {
        server.emit('close');
      }
    }

    expect(store.status).toBe('failed');
    expect(store.lastError).toBe('port_in_use');
  });

  it('fails with listen_failed when listen throws', async () => {
    createServer.mockImplementationOnce((options: object) => {
      const server = new FakeServer(options);
      server.listen.mockImplementation(() => {
        throw new Error('permission denied');
      });
      createdServers.push(server);
      return server;
    });
    store.setEnabled(true);
    await flush();

    expect(store.status).toBe('failed');
    expect(store.lastError).toBe('listen_failed');
  });

  it('runs 1 generation at a time with a FIFO queue of 4 and returns 429 Retry-After beyond it', async () => {
    const held = heldContext();
    const {server, key} = await startWithAutoKey();
    const post = (tag: string) => {
      const body = JSON.stringify({messages: [{role: 'user', content: tag}]});
      return `POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1:8080\r\nAuthorization: Bearer ${key}\r\nContent-Length: ${body.length}\r\n\r\n${body}`;
    };

    const admitted = Array.from({length: 5}, () => server.connect());
    const overflow = server.connect();
    admitted.forEach((socket, index) => socket.receive(post(`req-${index}`)));
    overflow.receive(post('req-overflow'));
    await flush();

    // Only 1 runs on the engine; 4 wait in FIFO order; 6th gets 429 Retry-After.
    expect(held.context.completion).toHaveBeenCalledTimes(1);
    expect(overflow.output).toMatch(/^HTTP\/1\.1 429 Too Many Requests\r\n/);
    expect(overflow.output).toContain('Retry-After: 5\r\n');
    expect(overflow.output).toContain('"code":"rate_limit_exceeded"');

    for (let i = 0; i < 5; i++) {
      expect(held.context.completion).toHaveBeenCalledTimes(i + 1);
      expect(admitted[i].output).toBe('');
      held.settle(i);
      await flush();
      expect(admitted[i].output).toMatch(/^HTTP\/1\.1 200 /);
    }
    expect(mockModelStore.isGenerationBusy).toBe(false);
  });

  it('queues API requests fairly behind an active UI generation', async () => {
    const held = heldContext();
    const {server, key} = await startWithAutoKey();
    const body = '{"messages":[{"role":"user","content":"from-api"}]}';
    const post = `POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1:8080\r\nAuthorization: Bearer ${key}\r\nContent-Length: ${body.length}\r\n\r\n${body}`;

    // UI chat acquires the generation slot first.
    const uiLease = await mockModelStore.acquireGeneration();
    expect(uiLease).not.toBeNull();

    const apiSocket = server.connect();
    apiSocket.receive(post);
    await flush();
    // API request waits cleanly without calling the engine while UI holds the lease.
    expect(held.context.completion).not.toHaveBeenCalled();

    // Once UI finishes, the queued API request runs immediately.
    uiLease!.end();
    await flush();
    expect(held.context.completion).toHaveBeenCalledTimes(1);
    held.settle(0);
    await flush();
    expect(apiSocket.output).toMatch(/^HTTP\/1\.1 200 /);
    expect(mockModelStore.isGenerationBusy).toBe(false);
  });

  it('serves a keyed client end to end, until stopped mid-stream', async () => {
    getPassword.mockResolvedValueOnce({username: 'apiKey', password: 'k1'});
    const context = {
      completion: jest.fn(
        (_params: unknown, onData: (data: {content: string}) => void) =>
          new Promise(resolve => {
            onData({content: 'héllo 日本 👋'});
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
    const server = await startRunning();
    const auth = 'Authorization: Bearer k1\r\n';

    const refused = server.connect();
    refused.receive(CHAT());
    const models = server.connect();
    models.receive(MODELS.replace('\r\n\r\n', `\r\n${auth}\r\n`));
    await flush();
    expect(refused.output).toMatch(/^HTTP\/1\.1 401 /);
    expect(models.output).toContain('"id":"model-1"');

    const socket = server.connect();
    socket.receive(CHAT(auth));
    await flush();
    expect(socket.output).toContain('"content":"héllo 日本 👋"');
    expect(mockModelStore.isGenerationBusy).toBe(true);

    store.setEnabled(false);
    await flush();
    expect(socket.destroyed).toBe(true);
    expect(context.stopCompletion).toHaveBeenCalledTimes(1);
    expect(mockModelStore.isGenerationBusy).toBe(false);
    expect(server.close).toHaveBeenCalled();
    expect(store.status).toBe('stopped');
  });

  it('serves no model while a remote model is active', () => {
    mockModelStore.engine = {
      completion: jest.fn(),
      stopCompletion: jest.fn(),
    } as never;
    expect(store.servedModelId).toBeUndefined();
  });

  it('generates and enforces a random bearer token when Keychain has none, and supports live rotation', async () => {
    const {server, key: firstKey} = await startWithAutoKey();
    expect(firstKey).toMatch(/^mimir_[0-9a-f]{48}$/);
    expect(store.hasApiKey).toBe(true);
    expect(store.revealedApiKey).toBe(firstKey);

    const missing = server.connect();
    missing.receive(MODELS);
    await flush();
    expect(missing.output).toMatch(/^HTTP\/1\.1 401 /);

    const wrong = server.connect();
    wrong.receive(
      MODELS.replace('\r\n\r\n', '\r\nAuthorization: Bearer wrong\r\n\r\n'),
    );
    await flush();
    expect(wrong.output).toMatch(/^HTTP\/1\.1 401 /);

    const valid = server.connect();
    valid.receive(
      MODELS.replace(
        '\r\n\r\n',
        `\r\nAuthorization: Bearer ${firstKey}\r\n\r\n`,
      ),
    );
    await flush();
    expect(valid.output).toMatch(/^HTTP\/1\.1 200 /);

    store.dismissRevealedApiKey();
    expect(store.revealedApiKey).toBeUndefined();

    const rotatedKey = await store.rotateApiKey();
    expect(rotatedKey).toMatch(/^mimir_[0-9a-f]{48}$/);
    expect(rotatedKey).not.toBe(firstKey);
    expect(store.revealedApiKey).toBe(rotatedKey);

    const stale = server.connect();
    stale.receive(
      MODELS.replace(
        '\r\n\r\n',
        `\r\nAuthorization: Bearer ${firstKey}\r\n\r\n`,
      ),
    );
    await flush();
    expect(stale.output).toMatch(/^HTTP\/1\.1 401 /);

    const fresh = server.connect();
    fresh.receive(
      MODELS.replace(
        '\r\n\r\n',
        `\r\nAuthorization: Bearer ${rotatedKey}\r\n\r\n`,
      ),
    );
    await flush();
    expect(fresh.output).toMatch(/^HTTP\/1\.1 200 /);
  });

  it('fails without listening when the Keychain read fails', async () => {
    runInAction(() => {
      store.hasApiKey = true;
    });
    getPassword.mockRejectedValueOnce(new Error('locked'));
    store.setEnabled(true);
    await flush();

    expect(store.status).toBe('failed');
    expect(store.lastError).toBe('key_unavailable');
    expect(createdServers).toHaveLength(0);
    expect(getWifiIPv4).not.toHaveBeenCalled();
    expect(store.hasApiKey).toBe(true);
  });

  it('auto-generates a new key on start after a failed read once cleared', async () => {
    getPassword.mockRejectedValueOnce(new Error('locked'));
    store.setEnabled(true);
    await flush();
    expect(store.status).toBe('failed');

    store.setEnabled(false);
    await expect(store.clearApiKey()).resolves.toBe(true);
    const {key} = await startWithAutoKey();
    expect(store.status).toBe('running');
    expect(store.hasApiKey).toBe(true);
    expect(key).toMatch(/^mimir_[0-9a-f]{48}$/);
  });

  it('reports a failed Keychain write or removal and keeps hasApiKey', async () => {
    runInAction(() => {
      store.hasApiKey = false;
    });
    (Keychain.setGenericPassword as jest.Mock).mockRejectedValueOnce(
      new Error('no'),
    );
    await expect(store.setApiKey('secret')).resolves.toBe(false);
    expect(store.hasApiKey).toBe(false);

    runInAction(() => {
      store.hasApiKey = true;
    });
    (Keychain.resetGenericPassword as jest.Mock).mockRejectedValueOnce(
      new Error('no'),
    );
    await expect(store.clearApiKey()).resolves.toBe(false);
    expect(store.hasApiKey).toBe(true);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret');
  });

  it('refuses an empty key', async () => {
    await expect(store.setApiKey('')).resolves.toBe(false);
  });

  it('shows the loopback URL when the Wi-Fi address cannot be read', async () => {
    store.setLanEnabled(true);
    getWifiIPv4.mockRejectedValueOnce(new Error('no wifi'));
    await startRunning();
    expect(store.lanAddress).toBeUndefined();
    expect(store.baseUrl).toBe('http://127.0.0.1:8080/v1');
  });

  it('destroys open connections when a running listener fails unexpectedly', async () => {
    const server = await startRunning();
    const openSocket = server.connect();
    try {
      openSocket.receive('GET /v1/models HTTP/1.1\r\nHost: 127.0.0.1');

      server.emitError(new Error('listener died'));
      await flush();

      expect(store.status).toBe('failed');
      expect(openSocket.destroyed).toBe(true);
    } finally {
      store.setEnabled(false);
    }
  });

  it('keeps a rotated API key when rotateApiKey finishes while LAN lookup is pending in start', async () => {
    getPassword.mockResolvedValueOnce({username: 'apiKey', password: 'k1'});
    store.setLanEnabled(true);
    let resolveWifi!: (ip: string | null) => void;
    getWifiIPv4.mockImplementationOnce(
      () =>
        new Promise<string | null>(resolve => {
          resolveWifi = resolve;
        }),
    );

    store.setEnabled(true);
    await flush();

    const rotatedKey = await store.rotateApiKey();
    expect(rotatedKey).toMatch(/^mimir_[0-9a-f]{48}$/);

    resolveWifi('192.168.1.23');
    await flush();
    const server = lastServer();
    server.emitListening();

    const fresh = server.connect();
    fresh.receive(
      MODELS.replace(
        '\r\n\r\n',
        `\r\nAuthorization: Bearer ${rotatedKey}\r\n\r\n`,
      ),
    );
    await flush();
    expect(fresh.output).toMatch(/^HTTP\/1\.1 200 /);

    const stale = server.connect();
    stale.receive(
      MODELS.replace('\r\n\r\n', '\r\nAuthorization: Bearer k1\r\n\r\n'),
    );
    await flush();
    expect(stale.output).toMatch(/^HTTP\/1\.1 401 /);
    expect(store.revealedApiKey).toBe(rotatedKey);
  });

  it('keeps a rotated API key when rotateApiKey finishes while readApiKey is pending in start', async () => {
    let resolveKey!: (value: false) => void;
    getPassword.mockImplementationOnce(
      () =>
        new Promise<false>(resolve => {
          resolveKey = resolve;
        }),
    );

    store.setEnabled(true);
    await flush();

    const rotatedKey = await store.rotateApiKey();
    expect(rotatedKey).toMatch(/^mimir_[0-9a-f]{48}$/);

    resolveKey(false);
    await flush();
    const server = lastServer();
    server.emitListening();

    const fresh = server.connect();
    fresh.receive(
      MODELS.replace(
        '\r\n\r\n',
        `\r\nAuthorization: Bearer ${rotatedKey}\r\n\r\n`,
      ),
    );
    await flush();
    expect(fresh.output).toMatch(/^HTTP\/1\.1 200 /);
    expect(store.revealedApiKey).toBe(rotatedKey);
  });

  it('ignores late listening and connection events on a failed listener', async () => {
    getPassword.mockResolvedValueOnce({username: 'apiKey', password: 'k1'});
    const server = await startRunning();

    // Sudden listener close transitions to failed and drops listener/apiKey.
    server.emit('close');
    expect(store.status).toBe('failed');

    const lateSocket = server.connect();
    lateSocket.receive(
      MODELS.replace('\r\n\r\n', '\r\nAuthorization: Bearer k1\r\n\r\n'),
    );
    await flush();
    expect(lateSocket.destroyed).toBe(true);
    expect(lateSocket.output).toBe('');

    const closeCallsBefore = server.close.mock.calls.length;
    server.emitListening();
    expect(store.status).toBe('failed');
    expect(server.close.mock.calls.length).toBeGreaterThan(closeCallsBefore);
  });

  it('does not let stale clearApiKey, setApiKey, or launch Keychain reads clobber a newer key', async () => {
    const resetPassword = Keychain.resetGenericPassword as jest.Mock;
    const setPassword = Keychain.setGenericPassword as jest.Mock;

    // 1. clearApiKey racing with rotateApiKey
    let resolveReset!: () => void;
    resetPassword.mockImplementationOnce(
      () => new Promise<void>(resolve => (resolveReset = resolve)),
    );
    const clearing = store.clearApiKey();
    const rotated = await store.rotateApiKey();
    expect(rotated).toMatch(/^mimir_[0-9a-f]{48}$/);
    resolveReset();
    await expect(clearing).resolves.toBe(false);
    expect(store.hasApiKey).toBe(true);
    expect(store.revealedApiKey).toBe(rotated);

    // 2. setApiKey racing with rotateApiKey
    let resolveSet!: () => void;
    setPassword.mockImplementationOnce(
      () => new Promise<void>(resolve => (resolveSet = resolve)),
    );
    const setting = store.setApiKey('manual-key');
    const rotatedAgain = await store.rotateApiKey();
    expect(rotatedAgain).toMatch(/^mimir_[0-9a-f]{48}$/);
    resolveSet();
    await expect(setting).resolves.toBe(false);
    expect(store.hasApiKey).toBe(true);
    expect(store.revealedApiKey).toBe(rotatedAgain);

    // 3. Constructor launch read resolving {kind: 'none'} after rotateApiKey
    let resolveLaunchRead!: (value: false) => void;
    let isolated!: typeof store;
    jest.isolateModules(() => {
      require('react-native-keychain').getGenericPassword.mockImplementationOnce(
        () =>
          new Promise<false>(resolve => {
            resolveLaunchRead = resolve;
          }),
      );
      isolated = require('../LocalApiServerStore').localApiServerStore;
    });
    const launchRotated = await isolated.rotateApiKey();
    expect(launchRotated).toMatch(/^mimir_[0-9a-f]{48}$/);
    resolveLaunchRead(false);
    await flush();
    expect(isolated.hasApiKey).toBe(true);
  });
});
