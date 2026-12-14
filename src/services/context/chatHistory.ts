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
import {withThinkingBudget} from '../templates';

import {buildSummaryMessages} from './summary';

/** Thinking a summary may take if the template thinks despite the hint. */
export const SUMMARY_THINKING_BUDGET_TOKENS = 64;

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
    /** Format with the model's Jinja template, as the reply does. */
    jinja?: boolean;
  } = {},
): (request: SummaryRequest) => Promise<string> {
  const {
    signal,
    stop,
    maxTokens = DEFAULT_CONTEXT_POLICY.summaryMaxTokens,
    jinja = true,
  } = options;
  return async ({transcript, previousSummary}) => {
    if (signal?.aborted) {
      throw new Error('summary aborted');
    }
    // Thinking off; a template that thinks anyway gets a small budget so the
    // summary still fits in `maxTokens`.
    const params = withThinkingBudget<ApiCompletionParams>(
      {
        messages: buildSummaryMessages(transcript, previousSummary),
        n_predict: maxTokens,
        temperature: 0.3,
        jinja,
        enable_thinking: false,
        reasoning_format: 'auto',
        chat_template_kwargs: {enable_thinking: false},
        ...(stop && stop.length > 0 ? {stop} : {}),
      },
      SUMMARY_THINKING_BUDGET_TOKENS,
    );
    const onAbort = () => {
      engine.stopCompletion().catch(() => {});
    };
    signal?.addEventListener('abort', onAbort, {once: true});
    try {
      const result = await engine.completion(params);
      if (signal?.aborted) {
        throw new Error('summary aborted');
      }
      // Only the parsed answer: raw `text` can be thinking whose open tag
      // was in the prompt. An empty answer means slide.
      return result.content ?? '';
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  };
}
