/**
 * The summary of dropped turns: the request the loaded model answers, and the
 * block the result becomes in the system prompt.
 */

import type {ChatMessage} from '../../utils/types';
import {removeThinkingParts} from '../../utils/chat';

/** Heading of the summary block added to the system prompt. */
export const SUMMARY_HEADING =
  'Summary of the earlier conversation (older messages no longer fit in the context):';

export const SUMMARY_INSTRUCTION =
  'You compress chat history. Summarize the conversation you are given: ' +
  "the user's goals, key facts, names, numbers, decisions and open " +
  'questions. Keep any earlier summary that still matters. Use the language ' +
  'of the conversation, plain text, at most 150 words. Add nothing that was ' +
  'not said.';

/** Tokens the instruction and request frame take, on top of the transcript. */
export const SUMMARY_REQUEST_OVERHEAD_TOKENS = 160;

/** The system prompt fragment that carries a summary. */
export function summaryBlock(summary: string): string {
  return `${SUMMARY_HEADING}\n${summary}`;
}

const ROLE_LABEL: Record<ChatMessage['role'], string> = {
  system: 'System',
  user: 'User',
  assistant: 'Assistant',
  tool: 'Tool result',
};

/** One transcript line for a message; empty when it has nothing to say. */
export function transcriptLine(message: ChatMessage): string {
  let text = '';
  if (typeof message.content === 'string') {
    text = message.content;
  } else if (Array.isArray(message.content)) {
    const parts = message.content.map(part =>
      part.type === 'image_url' ? '[image]' : (part.text ?? ''),
    );
    text = parts.join(' ');
  }
  text = removeThinkingParts(text).trim();
  if (message.tool_calls && message.tool_calls.length > 0) {
    const names = message.tool_calls
      .map(call => call.function?.name)
      .filter(Boolean)
      .join(', ');
    text = `${text}${text ? ' ' : ''}[called ${names || 'a tool'}]`;
  }
  return text ? `${ROLE_LABEL[message.role]}: ${text}` : '';
}

/**
 * The transcript of `lines` (oldest first) that fits `budget` tokens, keeping
 * the newest lines when not all fit. `tokens[i]` is the cost of `lines[i]`.
 */
export function fitTranscript(
  lines: readonly string[],
  tokens: readonly number[],
  budget: number,
): string {
  const kept: string[] = [];
  let used = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i]) {
      continue;
    }
    if (used + tokens[i] > budget) {
      break;
    }
    used += tokens[i];
    kept.unshift(lines[i]);
  }
  return kept.join('\n');
}

/** The messages that ask the model for the summary. */
export function buildSummaryMessages(
  transcript: string,
  previousSummary = '',
): ChatMessage[] {
  const earlier = previousSummary
    ? `Earlier summary:\n${previousSummary}\n\n`
    : '';
  return [
    {role: 'system', content: SUMMARY_INSTRUCTION},
    {
      role: 'user',
      content: `${earlier}Conversation:\n${transcript}\n\nWrite the summary now.`,
    },
  ];
}

/** The summary text from a model reply: no thinking, no heading echo. */
export function cleanSummary(reply: string | undefined): string {
  if (!reply) {
    return '';
  }
  let text = removeThinkingParts(reply).trim();
  if (text.startsWith(SUMMARY_HEADING)) {
    text = text.slice(SUMMARY_HEADING.length).trim();
  }
  return text.replace(/^summary:\s*/i, '').trim();
}
