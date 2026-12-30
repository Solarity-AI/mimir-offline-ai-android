/**
 * Runs the context policy on a chat's history before a send.
 *
 * Compaction is sticky per session: the dropped message ids and the summary
 * are remembered, so later sends reuse them (same prompt prefix, no new
 * summary) until the prompt reaches the trigger again. Each new summary folds
 * in the previous one. The memory lives as long as the caller keeps it (the
 * chat hook keeps it in memory, so an app restart summarizes once more).
 */

import type {ChatMessage} from '../../utils/types';

import {
  DEFAULT_CONTEXT_POLICY,
  applyCompaction,
  planCompaction,
  resolveStrategy,
  type ContextPolicy,
} from './policy';
import {
  SUMMARY_REQUEST_OVERHEAD_TOKENS,
  cleanSummary,
  cutLineToFit,
  fitTranscript,
  summaryBlock,
  transcriptLine,
} from './summary';
import type {TokenCounter} from './tokens';

/** One stored chat row, as the API messages it sends. */
export interface HistoryEntry {
  id: string;
  /** A pinned row keeps its whole turn through every compaction. */
  pinned?: boolean;
  messages: ChatMessage[];
}

export interface SessionCompaction {
  /** The context window the compaction was made for. */
  nCtx: number;
  /** Ids of the rows already dropped, oldest first. */
  droppedIds: string[];
  /** Summary of the dropped rows; empty after a slide. */
  summary: string;
}

/** Per-session compaction state, keyed by session id. */
export type CompactionMemory = Map<string, SessionCompaction>;

export interface SummaryRequest {
  transcript: string;
  previousSummary: string;
}

export interface CompactHistoryInput {
  sessionId: string;
  /** The session's rows, oldest first, without the message being sent. */
  entries: HistoryEntry[];
  /** System prompt, tools and the message being sent, in tokens. */
  fixedTokens: number;
  /** The context window in tokens. */
  nCtx: number;
  policy?: ContextPolicy;
  /** The loaded model's parameter count; 0 or missing when unknown. */
  modelParams?: number;
  counter: TokenCounter;
  /**
   * Asks the loaded model for a summary (at most `summaryMaxTokens`) and
   * returns its raw reply. Missing, throwing or empty means slide.
   */
  summarize?: (request: SummaryRequest) => Promise<string>;
  memory: CompactionMemory;
  /**
   * The send's stop signal. A stop during the summary throws and remembers
   * nothing, so a stop tap never turns a summary into a silent drop.
   */
  signal?: AbortSignal;
}

export type CompactionAction = 'none' | 'reused' | 'summarized' | 'slid';

export interface CompactHistoryResult {
  /** The rows to send, oldest first. */
  entries: HistoryEntry[];
  /** Summary of earlier rows to add to the system prompt; empty for none. */
  summary: string;
  /** Estimated prompt tokens of what will be sent. */
  promptTokens: number;
  action: CompactionAction;
  /** Rows dropped by this call (not counting earlier compactions). */
  droppedNow: number;
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

async function entryTokens(
  entry: HistoryEntry,
  counter: TokenCounter,
): Promise<number> {
  const counts = await Promise.all(
    entry.messages.map(message => counter.countMessage(message)),
  );
  return sum(counts);
}

export async function compactHistory(
  input: CompactHistoryInput,
): Promise<CompactHistoryResult> {
  const policy = input.policy ?? DEFAULT_CONTEXT_POLICY;
  const {counter, memory, sessionId, nCtx} = input;
  const all = input.entries.filter(entry => entry.messages.length > 0);

  // Reuse an earlier compaction while every dropped row is still present and
  // unpinned, and the window is the same (a larger context brings old turns
  // back, and pinning or deleting a dropped row invalidates the summary).
  let remembered = memory.get(sessionId);
  if (remembered) {
    const byId = new Map(all.map(entry => [entry.id, entry]));
    const stale =
      remembered.nCtx !== nCtx ||
      remembered.droppedIds.length === 0 ||
      remembered.droppedIds.some(id => {
        const entry = byId.get(id);
        return !entry || entry.pinned === true;
      });
    if (stale) {
      memory.delete(sessionId);
      remembered = undefined;
    }
  }
  const droppedBefore = new Set(remembered?.droppedIds ?? []);
  const working = all.filter(entry => !droppedBefore.has(entry.id));
  const carried = remembered?.summary ?? '';
  const carriedTokens = carried
    ? await counter.countText(summaryBlock(carried))
    : 0;

  const tokens = await Promise.all(
    working.map(entry => entryTokens(entry, counter)),
  );
  const strategy = resolveStrategy(policy, input.modelParams);
  const plan = planCompaction({
    items: working.map((entry, i) => ({
      role: entry.messages[0].role,
      tokens: tokens[i],
      pinned: entry.pinned,
    })),
    fixedTokens: input.fixedTokens,
    summaryTokens: carriedTokens,
    nCtx,
    policy: {...policy, strategy},
  });

  if (!plan.compact) {
    return {
      entries: working,
      summary: carried,
      promptTokens: plan.promptTokens,
      action: remembered ? 'reused' : 'none',
      droppedNow: 0,
    };
  }

  const {kept, dropped} = applyCompaction(working, plan);
  const dropSet = new Set(plan.drop);
  const keptTokens = sum(tokens.filter((_, i) => !dropSet.has(i)));

  let summary = carried;
  let action: CompactionAction = 'slid';
  if (strategy === 'summarize' && input.summarize) {
    try {
      const fresh = await summarizeDropped(
        dropped,
        carried,
        carriedTokens,
        nCtx,
        policy,
        counter,
        input.summarize,
      );
      if (fresh) {
        summary = fresh;
        action = 'summarized';
      }
    } catch (error) {
      if (input.signal?.aborted) {
        throw error;
      }
      console.warn('[context] summary failed; dropping old turns', error);
    }
  }
  if (input.signal?.aborted) {
    throw new Error('compaction aborted');
  }

  memory.set(sessionId, {
    nCtx,
    droppedIds: [
      ...(remembered?.droppedIds ?? []),
      ...dropped.map(entry => entry.id),
    ],
    summary,
  });

  const summaryTokens = summary
    ? summary === carried
      ? carriedTokens
      : await counter.countText(summaryBlock(summary))
    : 0;
  return {
    entries: kept,
    summary,
    promptTokens: input.fixedTokens + keptTokens + summaryTokens,
    action,
    droppedNow: dropped.length,
  };
}

async function summarizeDropped(
  dropped: HistoryEntry[],
  previousSummary: string,
  previousSummaryTokens: number,
  nCtx: number,
  policy: ContextPolicy,
  counter: TokenCounter,
  summarize: (request: SummaryRequest) => Promise<string>,
): Promise<string> {
  const lines = dropped.flatMap(entry => entry.messages.map(transcriptLine));
  const lineTokens = await Promise.all(
    lines.map(async line => (line ? (await counter.countText(line)) + 1 : 0)),
  );
  // The request itself must fit the window, with room for the summary.
  const budget =
    nCtx -
    policy.summaryMaxTokens -
    SUMMARY_REQUEST_OVERHEAD_TOKENS -
    previousSummaryTokens;
  let transcript = fitTranscript(lines, lineTokens, budget);
  if (!transcript) {
    // Nothing fit because the newest dropped line alone is over the budget:
    // keep its start instead of losing the whole summary.
    let newest = lines.length - 1;
    while (newest >= 0 && !lines[newest]) {
      newest--;
    }
    if (newest >= 0 && budget > 0) {
      transcript = await cutLineToFit(lines[newest], budget, counter);
    }
  }
  if (!transcript) {
    return '';
  }
  return cleanSummary(await summarize({transcript, previousSummary}));
}
