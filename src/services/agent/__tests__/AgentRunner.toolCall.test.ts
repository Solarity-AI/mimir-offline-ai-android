import {createFakeMcpServer} from '../../../../jest/fakeMcpServer';
import {InferenceCompletionEngine} from '../../../api/completionEngines';
import type {
  ApiCompletionParams,
  CompletionResult,
} from '../../../utils/completionTypes';
import type {InferenceEngine} from '../../engine';
import {McpClient, registerMcpTools} from '../../mcp';
import {CalculateEngine} from '../../talents/CalculateEngine';
import {TalentRegistry} from '../../talents/TalentRegistry';
import {runAgent} from '../AgentRunner';
import type {AgentEvent} from '../AgentRunner.types';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const callTool = (name: string, args: string): CompletionResult => ({
  text: '',
  content: '',
  tool_calls: [
    {id: 'call_1', type: 'function', function: {name, arguments: args}},
  ],
});

/** An on-device engine that plays back 1 result per turn. */
const scriptedEngine = (results: CompletionResult[]) => {
  const seen: ApiCompletionParams[] = [];
  const engine: InferenceEngine = {
    id: 'scripted',
    capabilities: {
      streaming: true,
      tokenize: false,
      embeddings: false,
      multimodal: false,
      toolCalls: true,
      speculativeDecoding: false,
    },
    isLoaded: () => true,
    load: async () => {},
    unload: async () => {},
    tokenize: async () => ({tokens: []}),
    stop: jest.fn(async () => {}),
    complete: async (params, onToken) => {
      const result = results[seen.length];
      seen.push(params);
      onToken?.({content: result.content, tool_calls: result.tool_calls});
      return result;
    },
  };
  return {engine, seen};
};

const setup = async () => {
  const server = createFakeMcpServer({
    tools: [
      {
        name: 'lookup',
        description: 'Finds a note',
        inputSchema: {
          type: 'object',
          properties: {id: {type: 'integer'}},
          required: ['id'],
        },
        run: args => ({
          content: [{type: 'text', text: `Note ${args.id}: milk`}],
        }),
      },
      {name: 'slow', inputSchema: {type: 'object'}},
    ],
  });
  globalThis.fetch = server.fetchMock as unknown as typeof fetch;
  const registry = new TalentRegistry();
  registry.register(new CalculateEngine());
  const {registered} = await registerMcpTools({
    client: new McpClient({url: 'http://127.0.0.1:3000/mcp'}),
    registry,
    server: 'notes',
    allowedTools: ['lookup', 'slow'],
  });
  return {server, registry, registered};
};

const start = (
  engine: InferenceEngine,
  registry: TalentRegistry,
  allowedTalentNames: string[],
  signal?: AbortSignal,
) =>
  runAgent({
    engine: new InferenceCompletionEngine(engine),
    initialParams: {
      messages: [{role: 'user', content: 'What is on note 7?'}],
      tools: registry.getAll().map(talent => talent.toToolDefinition()),
    } as ApiCompletionParams,
    allowedTalentNames,
    talentLookup: name => registry.get(name),
    triggerMarkers: [],
    messageId: 'message',
    signal,
  });

const collect = async (events: AsyncIterable<AgentEvent>) => {
  const all: AgentEvent[] = [];
  for await (const event of events) {
    all.push(event);
  }
  return all;
};

const finalAnswer = (events: AgentEvent[]) => {
  const last = events[events.length - 1];
  return last.type === 'run_finished' ? last.result.finalResult.content : last;
};

describe('tool calls end to end', () => {
  it('discovers an MCP tool, runs it and answers from its result', async () => {
    const {server, registry, registered} = await setup();
    const {engine, seen} = scriptedEngine([
      callTool('mcp_notes_lookup', '{"id":7}'),
      {text: 'Milk.', content: 'Milk.'},
    ]);

    const events = await collect(start(engine, registry, registered));

    expect(finalAnswer(events)).toBe('Milk.');
    expect(server.calls()).toHaveLength(1);
    expect(JSON.stringify(seen[0].tools)).toContain('mcp_notes_lookup');
    expect(seen[1].messages).toEqual([
      {role: 'user', content: 'What is on note 7?'},
      expect.objectContaining({
        role: 'assistant',
        tool_calls: [expect.objectContaining({id: 'call_1'})],
      }),
      {
        role: 'tool',
        tool_call_id: 'call_1',
        content: expect.stringContaining('Note 7: milk'),
      },
    ]);
  });

  it.each(['{"id":', '{"id":"seven"}'])(
    'hands bad arguments %s back to the model without calling the server',
    async args => {
      const {server, registry, registered} = await setup();
      const {engine, seen} = scriptedEngine([
        callTool('mcp_notes_lookup', args),
        {text: 'Sorry.', content: 'Sorry.'},
      ]);

      const events = await collect(start(engine, registry, registered));

      expect(finalAnswer(events)).toBe('Sorry.');
      expect(server.calls()).toEqual([]);
      expect(events).toContainEqual({
        type: 'tool_call_finished',
        outcome: expect.objectContaining({
          callId: 'call_1',
          result: expect.objectContaining({type: 'error'}),
        }),
      });
      expect(seen[1].messages).toHaveLength(3);
    },
  );

  it('refuses a registered tool the Pal did not switch on', async () => {
    const {server, registry} = await setup();
    const {engine, seen} = scriptedEngine([
      callTool('mcp_notes_lookup', '{"id":7}'),
      {text: 'No.', content: 'No.'},
    ]);

    await collect(start(engine, registry, ['calculate']));

    expect(server.calls()).toEqual([]);
    expect(JSON.stringify(seen[1].messages)).toContain('is not enabled');
  });

  it('Stop ends a running tool and starts no further turn', async () => {
    const {server, registry, registered} = await setup();
    const {engine, seen} = scriptedEngine([callTool('mcp_notes_slow', '{}')]);
    const controller = new AbortController();

    const run = collect(start(engine, registry, registered, controller.signal));
    while (server.calls().length === 0) {
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    controller.abort();
    const events = await run;

    expect(seen).toHaveLength(1);
    expect(events).toContainEqual({
      type: 'tool_call_finished',
      outcome: expect.objectContaining({
        result: expect.objectContaining({errorMessage: 'cancelled'}),
      }),
    });
    expect(server.methods()).toContain('notifications/cancelled');
  });

  it('opens no connection when only built-in tools run', async () => {
    const fetchMock = jest.fn();
    globalThis.fetch = fetchMock;
    const registry = new TalentRegistry();
    registry.register(new CalculateEngine());
    const {engine, seen} = scriptedEngine([
      callTool('calculate', '{"expression":"6*7"}'),
      {text: '42', content: '42'},
    ]);

    await collect(start(engine, registry, ['calculate']));

    expect(JSON.stringify(seen[1].messages)).toContain('42');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
