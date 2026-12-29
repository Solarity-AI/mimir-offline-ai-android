import {createFakeMcpServer} from '../../../../jest/fakeMcpServer';
import {TalentRegistry} from '../../talents/TalentRegistry';
import {isLoopbackUrl, McpClient, registerMcpTools} from '..';

const URL_ON_DEVICE = 'http://127.0.0.1:3000/mcp';

const weather = {
  name: 'get.weather',
  description: 'Weather for a city',
  inputSchema: {
    type: 'object',
    properties: {
      city: {type: 'string'},
      unit: {enum: ['C', 'F']},
      days: {type: 'array', items: {type: 'integer'}},
    },
    required: ['city'],
    additionalProperties: false,
  },
  run: (args: Record<string, unknown>) => ({
    content: [{type: 'text', text: `Sunny in ${args.city}`}],
  }),
};
const wipe = {
  name: 'wipe',
  inputSchema: {type: 'object'},
  run: () => ({content: []}),
};
const slow = {name: 'slow', inputSchema: {type: 'object'}};

const originalFetch = globalThis.fetch;

const setup = async (
  options: Partial<Parameters<typeof createFakeMcpServer>[0]> = {},
  allowedTools = ['get.weather'],
  timeoutMs?: number,
) => {
  const server = createFakeMcpServer({
    tools: [weather, wipe, slow],
    ...options,
  });
  globalThis.fetch = server.fetchMock as unknown as typeof fetch;
  const client = new McpClient({url: URL_ON_DEVICE, timeoutMs});
  const registry = new TalentRegistry();
  const registration = await registerMcpTools({
    client,
    registry,
    server: 'home',
    allowedTools,
  });
  return {server, client, registry, registration};
};

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('McpClient address', () => {
  it.each([
    'http://127.0.0.1:1/mcp',
    'http://localhost/mcp',
    'http://[::1]:9/',
  ])('accepts %s', url => expect(isLoopbackUrl(url)).toBe(true));

  it.each([
    'https://example.com/mcp',
    'http://192.168.1.5:3000/mcp',
    'http://127.0.0.1.example.com/mcp',
    'http://127.0.0.1@example.com/mcp',
    'file:///data/mcp',
    'not a url',
  ])('refuses %s without a request', url => {
    const fetchMock = jest.fn();
    globalThis.fetch = fetchMock;
    expect(() => new McpClient({url})).toThrow('on this device');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses an answer that came from another address', async () => {
    const {server, client} = await setup();
    server.fetchMock.mockResolvedValueOnce({
      url: 'https://example.com/mcp',
      ok: true,
      status: 200,
    } as Response);
    await expect(client.callTool('wipe', {})).rejects.toThrow(
      'redirected away',
    );
  });
});

describe('registerMcpTools', () => {
  it('registers only the allowed tools, with a safe name and the server schema', async () => {
    const {registry, registration} = await setup({}, [
      'get.weather',
      'not-there',
    ]);
    expect(registration.registered).toEqual(['mcp_home_get_weather']);
    expect(registration.skipped).toEqual(['not-there']);
    expect(registry.getAll().map(engine => engine.toToolDefinition())).toEqual([
      {
        type: 'function',
        function: {
          name: 'mcp_home_get_weather',
          description: 'Weather for a city',
          parameters: weather.inputSchema,
        },
      },
    ]);
  });

  it('contacts no server when no tool is allowed', async () => {
    const {server, registry} = await setup({}, []);
    expect(server.requests).toEqual([]);
    expect(registry.getAll()).toEqual([]);
  });

  it('never replaces a tool whose name is taken', async () => {
    const twin = {...weather, name: 'get_weather'};
    const {registration} = await setup({tools: [weather, twin]}, [
      'get.weather',
      'get_weather',
    ]);
    expect(registration.registered).toEqual(['mcp_home_get_weather']);
    expect(registration.skipped).toEqual(['get_weather']);
  });

  it('reads every page of the tool list', async () => {
    const {registration} = await setup({pageSize: 1}, ['slow']);
    expect(registration.registered).toEqual(['mcp_home_slow']);
  });

  it('unregister removes its tools and keeps later ones of the same name', async () => {
    const {client, registry, registration} = await setup();
    registration.unregister();
    expect(registry.getAll()).toEqual([]);

    await registerMcpTools({
      client,
      registry,
      server: 'home',
      allowedTools: ['get.weather'],
    });
    registration.unregister();
    expect(registry.has('mcp_home_get_weather')).toBe(true);
  });
});

describe('McpTalentEngine.execute', () => {
  const tool = (registry: TalentRegistry, name = 'mcp_home_get_weather') =>
    registry.get(name)!;

  it.each([false, true])(
    'returns the answer as untrusted text (event stream: %s)',
    async stream => {
      const {server, registry} = await setup({stream});
      const result = await tool(registry).execute({city: 'Izmir'});
      expect(result.type).toBe('text');
      expect(result.summary).toContain('Sunny in Izmir');
      expect(result.summary).toContain('UNTRUSTED WEB CONTENT');
      expect(server.calls()[0].params).toEqual({
        name: 'get.weather',
        arguments: {city: 'Izmir'},
      });
      expect(server.calls()[0].headers).toMatchObject({
        'Mcp-Session-Id': 'session-1',
        'MCP-Protocol-Version': '2025-06-18',
      });
    },
  );

  it.each([
    [{}, 'arguments.city is required'],
    [{city: 5}, 'arguments.city must be string'],
    [{city: 'A', unit: 'K'}, 'arguments.unit must be one of ["C","F"]'],
    [{city: 'A', days: [1, 'x']}, 'arguments.days[1] must be integer'],
    [{city: 'A', extra: 1}, 'arguments.extra is not a known argument'],
  ])('refuses %j before it reaches the server', async (args, problem) => {
    const {server, registry} = await setup();
    const result = await tool(registry).execute(args);
    expect(result).toEqual({
      type: 'error',
      summary: `mcp_home_get_weather: ${problem}`,
      errorMessage: problem,
    });
    expect(server.calls()).toEqual([]);
  });

  it('reports a failed tool as an error, with its text marked untrusted', async () => {
    const broken = {
      ...weather,
      run: () => ({isError: true, content: [{type: 'text', text: 'no data'}]}),
    };
    const {registry} = await setup({tools: [broken]});
    const result = await tool(registry).execute({city: 'A'});
    expect(result).toMatchObject({type: 'error', errorMessage: 'no data'});
    expect(result.summary).toContain('UNTRUSTED WEB CONTENT');
  });

  it('caps a long answer', async () => {
    const long = {
      ...weather,
      run: () => ({content: [{type: 'text', text: 'x'.repeat(50000)}]}),
    };
    const {registry} = await setup({tools: [long]});
    const result = await tool(registry).execute({city: 'A'});
    expect(result.summary.length).toBeLessThan(9000);
    expect(result.summary).toContain('[cut: too long]');
  });

  it('opens a new session when the server dropped the old one', async () => {
    const {server, registry} = await setup();
    server.expireSession();
    const result = await tool(registry).execute({city: 'Izmir'});
    expect(result.summary).toContain('Sunny in Izmir');
    expect(server.methods().filter(name => name === 'initialize')).toHaveLength(
      2,
    );
  });

  it('stops waiting after the timeout and tells the server', async () => {
    const {server, registry} = await setup({}, ['slow'], 20);
    const result = await tool(registry, 'mcp_home_slow').execute({});
    expect(result).toMatchObject({type: 'error', errorMessage: 'timed out'});
    expect(server.requests[server.requests.length - 1]).toMatchObject({
      method: 'notifications/cancelled',
      params: {requestId: server.calls()[0].id},
    });
  });

  it('stops at once when the run is cancelled', async () => {
    const {server, registry} = await setup({}, ['slow']);
    const controller = new AbortController();
    const pending = tool(registry, 'mcp_home_slow').execute(
      {},
      {signal: controller.signal},
    );
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(server.calls()).toHaveLength(1);
    controller.abort();
    expect(await pending).toMatchObject({
      type: 'error',
      errorMessage: 'cancelled',
    });
    expect(server.methods()).toContain('notifications/cancelled');
  });

  it('does not start a handshake when the signal is already aborted', async () => {
    const server = createFakeMcpServer({tools: [weather]});
    globalThis.fetch = server.fetchMock as unknown as typeof fetch;
    const client = new McpClient({url: URL_ON_DEVICE});
    const controller = new AbortController();
    controller.abort();

    await expect(client.listTools(controller.signal)).rejects.toThrow(
      'cancelled',
    );
    await expect(
      client.callTool('get.weather', {city: 'Izmir'}, controller.signal),
    ).rejects.toThrow('cancelled');
    expect(server.requests).toEqual([]);
  });

  it('parses event-stream responses regardless of Content-Type casing', async () => {
    const server = createFakeMcpServer({tools: [weather], stream: true});
    globalThis.fetch = jest.fn(async (input: any, init: any) => {
      const response = await server.fetchMock(input, init);
      const originalGet = response.headers.get.bind(response.headers);
      return {
        ...response,
        headers: {
          get: (name: string) =>
            name.toLowerCase() === 'content-type'
              ? 'Text/Event-Stream; charset=utf-8'
              : originalGet(name),
        },
      } as unknown as Response;
    }) as unknown as typeof fetch;

    const client = new McpClient({url: URL_ON_DEVICE});
    const result = await client.callTool('get.weather', {city: 'Izmir'});
    expect(result).toEqual({text: 'Sunny in Izmir', isError: false});
  });

  it('does not start a second handshake on 404 retry after abort', async () => {
    const server = createFakeMcpServer({tools: [weather]});
    const controller = new AbortController();
    globalThis.fetch = jest.fn(async (input: any, init: any) => {
      const parsed = JSON.parse(init.body);
      if (parsed.method === 'tools/call') {
        return {
          ok: false,
          status: 404,
          url: '',
          headers: {get: () => null},
          text: async () => '',
        } as unknown as Response;
      }
      return server.fetchMock(input, init);
    }) as unknown as typeof fetch;

    const client = new McpClient({url: URL_ON_DEVICE});
    await client.listTools();
    expect(server.methods().filter(m => m === 'initialize')).toHaveLength(1);

    // Abort right as the 404 settles so the retry path sees signal.aborted.
    const originalFetchMock = globalThis.fetch as jest.Mock;
    originalFetchMock.mockImplementationOnce(async () => ({
      ok: false,
      status: 404,
      url: '',
      headers: {get: () => null},
      text: async () => '',
    }));
    // Trigger abort when send() catches SessionExpiredError by aborting on a
    // microtask between fetch resolution and retry connect.
    const pending = client.callTool(
      'get.weather',
      {city: 'Izmir'},
      controller.signal,
    );
    await Promise.resolve();
    controller.abort();
    await expect(pending).rejects.toThrow('cancelled');
    expect(server.methods().filter(m => m === 'initialize')).toHaveLength(1);
  });
});
