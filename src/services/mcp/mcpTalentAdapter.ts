import type {TalentRegistry} from '../talents/TalentRegistry';
import type {
  TalentEngine,
  TalentExecuteContext,
  TalentResult,
  ToolDefinition,
} from '../talents/types';
import {wrapUntrusted} from '../talents/untrustedContent';

import {McpServerError, type McpClient, type McpTool} from './client';
import {findArgumentProblem} from './validateArgs';

const MAX_NAME_CHARS = 64;
const MAX_DESCRIPTION_CHARS = 1000;
const MAX_RESULT_CHARS = 8000;

/** OpenAI-style function names allow only these characters, up to 64. */
const toolNameFor = (server: string, tool: string) =>
  `mcp_${server}_${tool}`
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, MAX_NAME_CHARS);

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}\n[cut: too long]` : text;

/** 1 tool of an MCP server, offered to the model like a built-in talent. */
export class McpTalentEngine implements TalentEngine {
  readonly name: string;

  constructor(
    private readonly client: Pick<McpClient, 'callTool'>,
    server: string,
    private readonly tool: McpTool,
  ) {
    this.name = toolNameFor(server, tool.name);
  }

  async execute(
    args: Record<string, any>,
    ctx?: TalentExecuteContext,
  ): Promise<TalentResult> {
    const problem = findArgumentProblem(args, this.tool.inputSchema);
    if (problem) {
      return this.failure(problem);
    }
    try {
      const {text, isError} = await this.client.callTool(
        this.tool.name,
        args,
        ctx?.signal,
      );
      if (isError) {
        return this.serverFailure(text || 'the tool failed');
      }
      return {
        type: 'text',
        summary: text
          ? wrapUntrusted(clip(text, MAX_RESULT_CHARS))
          : `${this.name}: finished without output`,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return error instanceof McpServerError
        ? this.serverFailure(message)
        : this.failure(message);
    }
  }

  toToolDefinition(): ToolDefinition {
    return {
      type: 'function',
      function: {
        name: this.name,
        description: clip(
          this.tool.description || this.tool.name,
          MAX_DESCRIPTION_CHARS,
        ),
        parameters: this.tool.inputSchema,
      },
    };
  }

  private failure(message: string): TalentResult {
    return {
      type: 'error',
      summary: `${this.name}: ${message}`,
      errorMessage: message,
    };
  }

  private serverFailure(message: string): TalentResult {
    const clipped = clip(message, MAX_RESULT_CHARS);
    return {
      type: 'error',
      summary: `${this.name} failed.\n${wrapUntrusted(clipped)}`,
      errorMessage: clipped,
    };
  }
}

export interface RegisterMcpToolsOptions {
  client: Pick<McpClient, 'listTools' | 'callTool'>;
  registry: TalentRegistry;
  /** Short label the user gave this server; part of every tool name. */
  server: string;
  /** Exact tool names the user allowed. Nothing else is registered. */
  allowedTools: readonly string[];
  signal?: AbortSignal;
}

export interface McpRegistration {
  /** Names to switch on in a Pal. */
  registered: string[];
  /** Allowed tools the server lacks, or whose name or schema is unusable. */
  skipped: string[];
  unregister(): void;
}

/**
 * Adds the allowed tools of 1 MCP server to the talent registry. A Pal still
 * has to enable each of them before the model sees it.
 */
export async function registerMcpTools({
  client,
  registry,
  server,
  allowedTools,
  signal,
}: RegisterMcpToolsOptions): Promise<McpRegistration> {
  const engines: TalentEngine[] = [];
  const skipped: string[] = [];
  const offered = allowedTools.length ? await client.listTools(signal) : [];
  if (signal?.aborted) {
    throw new Error('cancelled');
  }
  for (const name of new Set(allowedTools)) {
    const tool = offered.find(item => item.name === name);
    const engine = tool && new McpTalentEngine(client, server, tool);
    if (
      !engine ||
      tool.inputSchema.type !== 'object' ||
      registry.has(engine.name)
    ) {
      skipped.push(name);
      continue;
    }
    registry.register(engine);
    engines.push(engine);
  }
  return {
    registered: engines.map(engine => engine.name),
    skipped,
    unregister: () => engines.forEach(engine => registry.unregister(engine)),
  };
}
