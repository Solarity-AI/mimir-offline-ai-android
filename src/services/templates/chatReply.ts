import type {MessageType} from '../../utils/types';
import {ReasoningStreamSplitter, type ReasoningTags} from './reasoningSplit';

const tagPairs: ReasoningTags[] = [
  'think',
  'thinking',
  'thought',
  'analysis',
].map(name => ({open: `<${name}>`, close: `</${name}>`}));

export const EMPTY_REPLY =
  'The model returned no answer. Try asking a shorter question.';

/** Historical replies may lack a native stop flag after process death. */
export function isInterruptedReply(message: MessageType.Any, userId: string) {
  if (message.metadata?.damaged || message.author.id === userId) {
    return false;
  }
  if (message.metadata?.interrupted) {
    return true;
  }
  const result = message.metadata?.completionResult;
  let raw: string | undefined;
  if (message.type === 'assistant_turn') {
    const steps = message.steps ?? [];
    const last = steps[steps.length - 1];
    if (!result && (!last || last.partial)) {
      return true;
    }
    raw = last?.content;
  } else if (message.type === 'text' && !message.metadata?.system) {
    raw = result?.content || message.text;
  }
  // Older text-only replies can end inside a raw thinking block.
  const text = raw?.trimStart();
  return (
    !!text &&
    tagPairs.some(
      ({open, close}) => text.startsWith(open) && !text.includes(close),
    )
  );
}

interface ChatReply {
  text?: string;
  content?: string;
  reasoningContent?: string;
  partial?: boolean;
  /** Flush held-back tag prefixes; defaults to `!partial`. */
  flush?: boolean;
  /** Delimiters from a loaded template when the native parser has no fields. */
  tags?: ReasoningTags;
  forcedOpen?: boolean;
}

/**
 * Native fields are cumulative. Some parsers supply only raw text, or emit
 * the start tag in the prompt and only the closing tag in the reply.
 * The empty-state copy belongs to the view and never enters the next prompt.
 */
export function readChatReply({
  text = '',
  content = '',
  reasoningContent = '',
  partial = false,
  flush = !partial,
  tags: templateTags,
  forcedOpen = false,
}: ChatReply): {reasoning: string; content: string} {
  let reasoning = partial ? reasoningContent : reasoningContent.trim();
  const parsed = content.trimStart();
  const raw = text.trimStart();
  const candidate = parsed || raw;
  let answer = parsed || (reasoning ? '' : raw);
  const matchesTags = ({open, close}: ReasoningTags) =>
    candidate.startsWith(open) ||
    (candidate.includes(close) && !candidate.includes(open));
  const alreadySplit =
    Boolean(parsed) && (Boolean(reasoning) || (Boolean(raw) && parsed !== raw));
  const tags =
    templateTags && ((forcedOpen && !alreadySplit) || matchesTags(templateTags))
      ? templateTags
      : tagPairs.find(matchesTags);
  if (tags) {
    const splitter = new ReasoningStreamSplitter(tags, {
      forcedOpen: !candidate.startsWith(tags.open),
    });
    splitter.feed(candidate);
    if (flush) {
      splitter.flush();
    }
    reasoning = reasoning || splitter.reasoning;
    answer = splitter.content;
  } else if (
    !flush &&
    candidate.length > 0 &&
    (templateTags?.open.startsWith(candidate) ||
      tagPairs.some(({open}) => open.startsWith(candidate)))
  ) {
    answer = '';
  }
  return {
    reasoning,
    content: partial ? answer : answer.trim() || EMPTY_REPLY,
  };
}

/** A thinking delimiter changes channel. It must never end generation. */
export function replyStops(stops?: string[], start?: string, end?: string) {
  const delimiters = new Set([
    start,
    end,
    ...tagPairs.flatMap(({open, close}) => [open, close]),
  ]);
  return stops?.filter(stop => stop && !delimiters.has(stop.trim()));
}
