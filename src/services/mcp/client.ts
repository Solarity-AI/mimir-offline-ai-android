import {SSEParser} from '../../api/sseParser';
import {isRecord} from '../search/providers/http';

const PROTOCOL_VERSION = '2025-06-18';
const DEFAULT_TIMEOUT_MS = 30000;
const MAX_RESPONSE_CHARS = 2 * 1024 * 1024;
const MAX_TOOL_PAGES = 20;

/** Only this device: an MCP server must never open a way out of offline mode. */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolResult {
  text: string;
  isError: boolean;
}

export interface McpClientOptions {
  /** Streamable HTTP endpoint on this device, e.g. `http://127.0.0.1:3000/mcp`. */
  url: string;
  token?: string;
  timeoutMs?: number;
}

/** Carries text written by the server, so callers must treat it as untrusted. */
export class McpServerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpServerError';
  }
}

class SessionExpiredError extends Error {}

export function isLoopbackUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return (
      url.protocol === 'http:' &&
      LOOPBACK_HOSTS.has(url.hostname.toLowerCase()) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

/** Settles with `promise`, or rejects as soon as `signal` aborts. */
function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return promise;
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('cancelled'));
    if (signal.aborted) {
      promise.catch(() => {});
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, {once: true});
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function parseMessages(body: string, contentType: string): unknown[] {
  if (contentType.toLowerCase().includes('text/event-stream')) {
    const parser = new SSEParser();
    return [...parser.feed(body), ...parser.flush()];
  }
  try {
    return [JSON.parse(body)];
  } catch {
    throw new Error('The MCP server sent an answer that is not JSON');
  }
}

function contentToText(result: Record<string, unknown>): string {
  const parts = Array.isArray(result.content) ? result.content : [];
  const text = parts
    .filter(isRecord)
    .map(part =>
      part.type === 'text' && typeof part.text === 'string'
        ? part.text
        : `[${String(part.type)} content not shown]`,
    )
    .join('\n');
  return !text && isRecord(result.structuredContent)
    ? JSON.stringify(result.structuredContent)
    : text;
}

/**
 * Minimal MCP client over Streamable HTTP: `initialize`, `tools/list` and
 * `tools/call`. It connects on first use and only to this device.
 */
export class McpClient {
  private readonly timeoutMs: number;
  private nextId = 1;
  private session: Promise<void> | null = null;
  private sessionId: string | null = null;
  private protocolVersion: string | null = null;

  constructor(private readonly options: McpClientOptions) {
    if (!isLoopbackUrl(options.url)) {
      throw new Error('An MCP server must run on this device (127.0.0.1)');
    }
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async listTools(signal?: AbortSignal): Promise<McpTool[]> {
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_TOOL_PAGES; page += 1) {
      const result = await this.request(
        'tools/list',
        cursor === undefined ? {} : {cursor},
        signal,
      );
      for (const tool of Array.isArray(result.tools) ? result.tools : []) {
        if (
          isRecord(tool) &&
          typeof tool.name === 'string' &&
          isRecord(tool.inputSchema)
        ) {
          tools.push({
            name: tool.name,
            description:
              typeof tool.description === 'string' ? tool.description : '',
            inputSchema: tool.inputSchema,
          });
        }
      }
      if (typeof result.nextCursor !== 'string' || !result.nextCursor) {
        return tools;
      }
      cursor = result.nextCursor;
    }
    throw new Error('The MCP server lists too many tools');
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<McpToolResult> {
    const result = await this.request(
      'tools/call',
      {name, arguments: args},
      signal,
    );
    return {text: contentToText(result), isError: result.isError === true};
  }

  private async request(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (signal?.aborted) {
      throw new Error('cancelled');
    }
    let usedSession = this.connect();
    await abortable(usedSession, signal);
    if (this.session && this.session !== usedSession) {
      usedSession = this.session;
      await abortable(usedSession, signal);
    }
    try {
      return await this.send(method, params, signal);
    } catch (error) {
      if (!(error instanceof SessionExpiredError)) {
        throw error;
      }
      if (signal?.aborted) {
        throw new Error('cancelled');
      }
      // The server refused the request without running it, so 1 retry is safe.
      if (this.session === usedSession) {
        this.session = null;
      }
      await abortable(this.connect(), signal);
      return this.send(method, params, signal);
    }
  }

  /** Shared by parallel calls, so 1 cancelled call never ends it for the rest. */
  private connect(): Promise<void> {
    if (!this.session) {
      const session = this.handshake();
      this.session = session;
      session.catch(() => {
        if (this.session === session) {
          this.session = null;
        }
      });
    }
    return this.session;
  }

  private async handshake(): Promise<void> {
    this.sessionId = null;
    this.protocolVersion = null;
    const result = await this.send('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: {name: 'mimir', version: '1'},
    });
    this.protocolVersion =
      typeof result.protocolVersion === 'string'
        ? result.protocolVersion
        : PROTOCOL_VERSION;
    await this.post({method: 'notifications/initialized'});
  }

  private async send(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const id = this.nextId;
    this.nextId += 1;
    let answer: {body: string; contentType: string};
    try {
      answer = await this.post({id, method, params}, signal);
    } catch (error) {
      if (
        method === 'tools/call' &&
        error instanceof Error &&
        (error.message === 'cancelled' || error.message === 'timed out')
      ) {
        // Closing the connection does not stop the tool; the server must be told.
        this.post({
          method: 'notifications/cancelled',
          params: {requestId: id, reason: error.message},
        }).catch(() => {});
      }
      throw error;
    }
    const message = parseMessages(answer.body, answer.contentType).find(
      (item): item is Record<string, unknown> =>
        isRecord(item) &&
        item.id === id &&
        ('result' in item || 'error' in item),
    );
    if (!message) {
      throw new Error('The MCP server sent no answer');
    }
    if (isRecord(message.error)) {
      throw new McpServerError(String(message.error.message ?? 'failed'));
    }
    if (!isRecord(message.result)) {
      throw new Error('The MCP server sent an answer without a result');
    }
    return message.result;
  }

  private async post(
    message: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{body: string; contentType: string}> {
    if (signal?.aborted) {
      throw new Error('cancelled');
    }
    const controller = new AbortController();
    let stoppedBy: 'cancelled' | 'timed out' | null = null;
    const stop = (reason: 'cancelled' | 'timed out') => {
      stoppedBy ??= reason;
      controller.abort();
    };
    const onAbort = () => stop('cancelled');
    const timer = setTimeout(() => stop('timed out'), this.timeoutMs);
    signal?.addEventListener('abort', onAbort, {once: true});
    try {
      return await abortable(
        this.exchange(message, controller.signal),
        controller.signal,
      );
    } catch (error) {
      throw stoppedBy ? new Error(stoppedBy) : error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  private async exchange(
    message: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<{body: string; contentType: string}> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (this.options.token) {
      headers.Authorization = `Bearer ${this.options.token}`;
    }
    const sentSession = this.sessionId;
    if (sentSession) {
      headers['Mcp-Session-Id'] = sentSession;
    }
    if (this.protocolVersion) {
      headers['MCP-Protocol-Version'] = this.protocolVersion;
    }
    const response = await fetch(this.options.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({jsonrpc: '2.0', ...message}),
      credentials: 'omit',
      redirect: 'error',
      signal,
    });
    // React Native's fetch follows redirects whatever `redirect` says.
    if (response.url && !isLoopbackUrl(response.url)) {
      throw new Error('The MCP server redirected away from this device');
    }
    if (response.status === 404 && sentSession) {
      throw new SessionExpiredError('The MCP session expired');
    }
    if (!response.ok) {
      throw new Error(`The MCP server answered ${response.status}`);
    }
    const body = await response.text();
    if (body.length > MAX_RESPONSE_CHARS) {
      throw new Error('The MCP server sent too much data');
    }
    if (message.method === 'initialize') {
      this.sessionId = response.headers.get('mcp-session-id');
    }
    return {body, contentType: response.headers.get('content-type') ?? ''};
  }
}
