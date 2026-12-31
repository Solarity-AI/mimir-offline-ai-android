import {assistant, removeThinkingParts} from '../../utils/chat';
import type {ChatMessage, MessageType} from '../../utils/types';
import {withoutCitations} from '../rag/cite';
import type {
  CompactHistoryResult,
  HistoryEntry,
  SummaryRequest,
} from './compactHistory';
import {DEFAULT_CONTEXT_POLICY, LOCAL_HISTORY_SHARE} from './policy';
import {
  cleanSummary,
  SUMMARY_REQUEST_OVERHEAD_TOKENS,
  summaryBlock,
  transcriptLine,
} from './summary';
import type {TokenCounter} from './tokens';

type Row = MessageType.Any;
type RollingSummary = {throughId: string; text: string};
type Window = {rows: Row[]; nCtx: number; counter: TokenCounter};

// Store order is newest first. Only materialize visible text for rows we
// actually visit. Never clone all the thinking, tool results and metadata.
function messageFor(row: Row): ChatMessage | undefined {
  if (row.metadata?.system) {
    return;
  }
  if (row.type === 'assistant_turn') {
    const text = row.steps
      .map(step => removeThinkingParts(step.content ?? '').trim())
      .filter(Boolean)
      .join('\n');
    const content = row.metadata?.sources ? withoutCitations(text) : text;
    return content ? {role: 'assistant', content} : undefined;
  }
  if (row.type === 'text' && row.text?.trim()) {
    return row.author.id === assistant.id
      ? {role: 'assistant', content: removeThinkingParts(row.text)}
      : {role: 'user', content: row.text};
  }
}

// A single checkpoint in the opening row survives a restart. Ignore a stale
// checkpoint when its boundary was removed (for example by editing a turn).
function checkpoint(rows: Row[]) {
  const first = rows[rows.length - 1];
  const saved = first?.metadata?.rollingSummary as RollingSummary | undefined;
  const end =
    saved?.throughId && typeof saved.text === 'string'
      ? rows.findIndex(row => row.id === saved.throughId)
      : -1;
  return {
    end: end < 0 ? rows.length : end,
    previous: end < 0 ? '' : saved!.text,
    first,
  };
}

// Bound long input before tokenizing it, without cutting a UTF-16 pair.
function prefix(text: string, limit: number): string {
  if (text.length <= limit) {
    return text;
  }
  const last = text.charCodeAt(limit - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? limit - 1 : limit);
}

// Keep a short verbatim source for names and numbers. Summarizing a summary
// repeatedly can otherwise change them, especially on smaller models.
function opening(row?: Row) {
  return row?.type === 'text' && row.author.id !== assistant.id
    ? prefix(row.text, 240)
    : '';
}

async function fitText(text: string, budget: number, counter: TokenCounter) {
  if (budget <= 0) {
    return '';
  }
  let part = prefix(text, budget * 8);
  while (part) {
    const count = await counter.countText(part);
    if (count <= budget) {
      return part;
    }
    part = prefix(part, Math.floor((part.length * budget) / count));
  }
  return '';
}

/** Fit whole turns backward from the newest, reserving room to answer. */
export async function localHistory({
  rows,
  nCtx,
  counter,
  fixedTokens,
}: Window & {fixedTokens: number}): Promise<CompactHistoryResult> {
  const {end, previous, first} = checkpoint(rows);
  const budget = Math.floor(nCtx * LOCAL_HISTORY_SHARE);
  let promptTokens = fixedTokens;
  let summary = '';
  async function addSummary() {
    const excerpt = opening(first);
    const memory = [excerpt && `Opening message: ${excerpt}`, previous]
      .filter(Boolean)
      .join('\n');
    const frame = await counter.countText(summaryBlock(''));
    summary = await fitText(
      memory,
      Math.min(Math.floor(nCtx / 5), budget - fixedTokens - frame - 4),
      counter,
    );
    if (summary) {
      promptTokens += (await counter.countText(summaryBlock(summary))) + 4;
    }
  }
  if (previous) {
    await addSummary();
  }
  const entries: HistoryEntry[] = [];
  let complete = 0;
  let committed = promptTokens;
  for (let i = 0; i < end; i++) {
    const message = messageFor(rows[i]);
    const newer = entries[entries.length - 1]?.messages[0].role;
    // A question without an answer, for example after Stop, stays out: strict
    // chat templates refuse 2 user turns in a row.
    if (!message || (message.role === 'user' && newer !== 'assistant')) {
      continue;
    }
    const cost = await counter.countMessage(message);
    if (promptTokens + cost > budget) {
      // A pending or cancelled summary must never block the next answer.
      // Fit the opening fact and trim any incomplete pair at the boundary.
      if (!previous) {
        promptTokens = fixedTokens;
        await addSummary();
        const extra = promptTokens - fixedTokens;
        committed += extra;
        while (complete && committed > budget) {
          const removed = entries[--complete];
          committed -= await counter.countMessage(removed.messages[0]);
          while (
            complete &&
            entries[complete - 1].messages[0].role !== 'user'
          ) {
            committed -= await counter.countMessage(
              entries[--complete].messages[0],
            );
          }
        }
      }
      entries.length = complete;
      promptTokens = committed;
      break;
    }
    entries.push({id: rows[i].id, messages: [message]});
    promptTokens += cost;
    if (message.role === 'user') {
      complete = entries.length;
      committed = promptTokens;
    }
  }
  return {
    entries: entries.reverse(),
    summary,
    promptTokens,
    action: previous ? 'reused' : summary ? 'slid' : 'none',
    droppedNow: end - entries.length,
  };
}

/** Summarize a bounded batch before history crowds out the next reply. */
export async function advanceSummary({
  rows,
  nCtx,
  counter,
  signal,
  summarize,
}: Window & {
  signal: AbortSignal;
  summarize: (request: SummaryRequest) => Promise<string>;
}): Promise<RollingSummary | undefined> {
  const {first, end, previous} = checkpoint(rows);
  if (!first || end < 2 || signal.aborted) {
    return;
  }
  const output = DEFAULT_CONTEXT_POLICY.summaryMaxTokens;
  const previousSummary = await fitText(
    previous,
    Math.floor(nCtx / 6),
    counter,
  );
  const budget =
    nCtx -
    output -
    SUMMARY_REQUEST_OVERHEAD_TOKENS -
    (await counter.countText(previousSummary));
  if (budget < 64) {
    return;
  }
  let used = 0;
  let throughId = '';
  const lines: string[] = [];
  let batchComplete = false;
  for (let i = end - 1; i >= 0; i--) {
    if (signal.aborted) {
      return;
    }
    const msg = messageFor(rows[i]);
    if (!msg) {
      continue;
    }
    if (msg.role === 'user' && used >= nCtx * 0.3) {
      batchComplete = true;
    }
    const line = transcriptLine(msg);
    const cost = (await counter.countText(line)) + 2;
    if (!batchComplete) {
      const part = await fitText(line, budget - used - 2, counter);
      if (part) {
        lines.push(part);
      }
      throughId = rows[i].id;
    }
    used += cost;
    if (batchComplete && used >= nCtx * 0.55) {
      break;
    }
  }
  if (used < nCtx * 0.55 || !lines.length || signal.aborted) {
    return;
  }
  const raw = await summarize({transcript: lines.join('\n'), previousSummary});
  const text = cleanSummary(raw);
  if (text && !signal.aborted) {
    return {throughId, text};
  }
}
