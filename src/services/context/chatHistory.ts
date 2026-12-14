/**
 * Glue between the chat send path and the context policy: stored rows to
 * history entries, and a summarizer that runs on the loaded model.
 */

import {convertToChatMessages} from '../../utils/chat';
import type {
  ApiCompletionParams,
  CompletionEngine,
} from '../../utils/completionTypes';
import type {ChatMessage, MessageType} from '../../utils/types';

import type {HistoryEntry, SummaryRequest} from './compactHistory';
import {DEFAULT_CONTEXT_POLICY} from './policy';
import {buildSummaryMessages} from './summary';

/**
 * Session rows (newest first, as the store keeps them) as history entries,
 * oldest first. Each row converts on its own, so the flattened entries equal
 * `convertToChatMessages(rows)`. A row with `metadata.pinned` is pinned.
 */
export function toHistoryEntries(
  rows: MessageType.Any[],
  isMultimodalEnabled: boolean,
): HistoryEntry[] {
  return [...rows].reverse().map(row => ({
    id: row.id,
    pinned: row.metadata?.pinned === true,
    messages: convertToChatMessages([row], isMultimodalEnabled),
  }));
}

/** The API messages of `entries`, oldest first. */
export function historyMessages(entries: HistoryEntry[]): ChatMessage[] {
  return entries.flatMap(entry => entry.messages);
}

/**
 * A summarizer that asks `engine` (the loaded model, under the caller's
 * generation lease) for a short summary: no thinking, no tools, no stream,
 * at most `maxTokens`. Stops the engine when `signal` aborts.
 */
export function createEngineSummarizer(
  engine: CompletionEngine,
  options: {
    signal?: AbortSignal;
    stop?: string[];
    maxTokens?: number;
  } = {},
): (request: SummaryRequest) => Promise<string> {
  const {
    signal,
    stop,
    maxTokens = DEFAULT_CONTEXT_POLICY.summaryMaxTokens,
  } = options;
  return async ({transcript, previousSummary}) => {
    if (signal?.aborted) {
      throw new Error('summary aborted');
    }
    const params: ApiCompletionParams = {
      messages: buildSummaryMessages(transcript, previousSummary),
      n_predict: maxTokens,
      temperature: 0.3,
      enable_thinking: false,
      reasoning_format: 'auto',
      chat_template_kwargs: {enable_thinking: false},
      ...(stop && stop.length > 0 ? {stop} : {}),
    };
    const onAbort = () => {
      engine.stopCompletion().catch(() => {});
    };
    signal?.addEventListener('abort', onAbort, {once: true});
    try {
      const result = await engine.completion(params);
      if (signal?.aborted) {
        throw new Error('summary aborted');
      }
      return result.content || result.text || '';
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  };
}
