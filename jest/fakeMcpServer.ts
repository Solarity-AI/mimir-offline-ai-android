interface FakeTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  run?: (args: Record<string, unknown>) => unknown;
}

export interface FakeMcpRequest {
  method: string;
  id?: number;
  params?: any;
  url: string;
  headers: Record<string, string>;
}

interface FakeMcpOptions {
  tools: FakeTool[];
  /** Tools per `tools/list` page. */
  pageSize?: number;
  /** Answer as an event stream instead of plain JSON. */
  stream?: boolean;
}

const abortError = () => {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
};

/**
 * An MCP server behind a `fetch` mock: a session id per `initialize`, 404 for
 * an unknown session. A tool without `run` never answers until aborted.
 */
export function createFakeMcpServer({
  tools,
  pageSize = 100,
  stream = false,
}: FakeMcpOptions) {
  const requests: FakeMcpRequest[] = [];
  let sessions = 0;
  let liveSession: string | null = null;

  const respond = (status: number, body = '', session?: string) =>
    ({
      ok: status >= 200 && status < 300,
      status,
      url: '',
      headers: {
        get: (name: string) =>
          ({
            'content-type': stream ? 'text/event-stream' : 'application/json',
            'mcp-session-id': session ?? null,
          })[name.toLowerCase()] ?? null,
      },
      text: async () => body,
    }) as unknown as Response;

  const answer = (
    id: number | undefined,
    payload: object,
    session?: string,
  ) => {
    const json = JSON.stringify({jsonrpc: '2.0', id, ...payload});
    const progress = JSON.stringify({
      jsonrpc: '2.0',
      method: 'notifications/progress',
    });
    return respond(
      200,
      stream
        ? `event: message\ndata: ${progress}\n\nevent: message\ndata: ${json}\n\n`
        : json,
      session,
    );
  };

  const handle = async (request: FakeMcpRequest): Promise<Response> => {
    const {method, id, params} = request;
    if (method === 'initialize') {
      sessions += 1;
      liveSession = `session-${sessions}`;
      return answer(
        id,
        {result: {protocolVersion: '2025-06-18', capabilities: {tools: {}}}},
        liveSession,
      );
    }
    if (request.headers['Mcp-Session-Id'] !== liveSession) {
      return respond(404);
    }
    if (method === 'tools/list') {
      const start = Number(params.cursor ?? 0);
      const end = start + pageSize;
      return answer(id, {
        result: {
          tools: tools
            .slice(start, end)
            .map(({name, description, inputSchema}) => ({
              name,
              description,
              inputSchema,
            })),
          ...(end < tools.length ? {nextCursor: String(end)} : {}),
        },
      });
    }
    if (method === 'tools/call') {
      const tool = tools.find(item => item.name === params.name);
      if (!tool) {
        return answer(id, {error: {code: -32602, message: 'Unknown tool'}});
      }
      return tool.run
        ? answer(id, {result: tool.run(params.arguments)})
        : new Promise<Response>(() => {});
    }
    return respond(202);
  };

  const fetchMock = jest.fn((input: any, init: any): Promise<Response> => {
    const request: FakeMcpRequest = {
      ...JSON.parse(init.body),
      url: String(input),
      headers: init.headers,
    };
    requests.push(request);
    return new Promise((resolve, reject) => {
      if (init.signal.aborted) {
        reject(abortError());
        return;
      }
      init.signal.addEventListener('abort', () => reject(abortError()));
      handle(request).then(resolve, reject);
    });
  });

  return {
    fetchMock,
    requests,
    methods: () => requests.map(request => request.method),
    calls: () => requests.filter(request => request.method === 'tools/call'),
    expireSession: () => {
      liveSession = 'expired';
    },
  };
}
