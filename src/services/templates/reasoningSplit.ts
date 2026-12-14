/**
 * Splits a streamed model reply into its thinking block and its answer.
 *
 * llama.rn already separates `reasoning_content` from `content` natively
 * (`reasoning_format: 'auto'`). This module is the JS reference of that
 * contract: the template fixtures check it against recorded token streams, and
 * callers that only have raw text (a remote server without a reasoning parser,
 * or a summary pass that must drop the thinking) can reuse it.
 */

/** The tags that open and close a model family's thinking block. */
export interface ReasoningTags {
  open: string;
  close: string;
}

/** What one `feed` (or `flush`) call added to each side. */
export interface ReasoningDelta {
  reasoning: string;
  content: string;
}

export interface ReasoningSplitOptions {
  /**
   * The prompt already opened the block (for example Qwen3 Thinking 2507 ends
   * its generation prompt with `<think>\n`), so the stream starts inside it
   * and carries only the close tag. See `isThinkingForcedOpen`.
   */
  forcedOpen?: boolean;
}

// Length of the longest suffix of `text` that is a proper prefix of `tag`:
// that much trailing text may be the start of a tag split across tokens.
const partialTagSuffix = (text: string, tag: string): number => {
  const max = Math.min(text.length, tag.length - 1);
  for (let n = max; n > 0; n--) {
    if (text.endsWith(tag.slice(0, n))) {
      return n;
    }
  }
  return 0;
};

/**
 * True when `prompt` ends inside an open thinking block: its last open tag
 * comes after its last close tag. Mirrors llama.cpp's `thinking_forced_open`.
 */
export function isThinkingForcedOpen(
  prompt: string,
  tags: ReasoningTags | null,
): boolean {
  if (!tags) {
    return false;
  }
  const lastOpen = prompt.lastIndexOf(tags.open);
  return lastOpen !== -1 && lastOpen > prompt.lastIndexOf(tags.close);
}

/**
 * Stateful splitter for a token stream. Only the first thinking block counts:
 * text before it and everything after its close tag is answer. A tag split
 * across tokens is held back until it is complete.
 *
 *   const splitter = new ReasoningStreamSplitter(tags, {forcedOpen});
 *   for (const token of stream) splitter.feed(token);
 *   splitter.flush();
 *   splitter.reasoning; // thinking, trimmed
 *   splitter.content;   // answer, trimmed
 */
export class ReasoningStreamSplitter {
  private state: 'before' | 'thinking' | 'answer';
  private pending = '';
  private reasoningText = '';
  private contentText = '';
  private thinkingTokenCount = 0;

  constructor(
    private readonly tags: ReasoningTags | null,
    options: ReasoningSplitOptions = {},
  ) {
    if (!tags) {
      this.state = 'answer';
    } else {
      this.state = options.forcedOpen ? 'thinking' : 'before';
    }
  }

  /** Thinking text so far, trimmed. */
  get reasoning(): string {
    return this.reasoningText.trim();
  }

  /** Answer text so far, trimmed. */
  get content(): string {
    return this.contentText.trim();
  }

  /** True while the stream is inside an unclosed thinking block. */
  get isThinking(): boolean {
    return this.state === 'thinking';
  }

  /**
   * Tokens fed while inside the thinking block. The thinking budget compares
   * against this count (see `thinkingBudget.ts`).
   */
  get thinkingTokens(): number {
    return this.thinkingTokenCount;
  }

  /** Feed one streamed token (or chunk); returns what it added to each side. */
  feed(chunk: string): ReasoningDelta {
    if (this.state === 'thinking') {
      this.thinkingTokenCount++;
    }
    this.pending += chunk;
    return this.drain(false);
  }

  /** End of stream: releases any text held back as a possible partial tag. */
  flush(): ReasoningDelta {
    return this.drain(true);
  }

  private drain(final: boolean): ReasoningDelta {
    const delta: ReasoningDelta = {reasoning: '', content: ''};
    const tags = this.tags;
    while (this.pending.length > 0) {
      if (!tags || this.state === 'answer') {
        delta.content += this.pending;
        this.pending = '';
        break;
      }
      if (this.state === 'before') {
        // Leading whitespace may precede the open tag; anything else means the
        // model answered without thinking.
        const trimmed = this.pending.trimStart();
        if (trimmed.startsWith(tags.open)) {
          this.pending = trimmed.slice(tags.open.length);
          this.state = 'thinking';
          continue;
        }
        if (!final && (trimmed === '' || tags.open.startsWith(trimmed))) {
          break;
        }
        this.state = 'answer';
        continue;
      }
      // state === 'thinking'
      const closeAt = this.pending.indexOf(tags.close);
      if (closeAt === -1) {
        const keep = final ? 0 : partialTagSuffix(this.pending, tags.close);
        delta.reasoning += this.pending.slice(0, this.pending.length - keep);
        this.pending = this.pending.slice(this.pending.length - keep);
        break;
      }
      delta.reasoning += this.pending.slice(0, closeAt);
      this.pending = this.pending.slice(closeAt + tags.close.length);
      this.state = 'answer';
    }
    this.reasoningText += delta.reasoning;
    this.contentText += delta.content;
    return delta;
  }
}

/** Splits a whole reply at once. */
export function splitReasoning(
  text: string,
  tags: ReasoningTags | null,
  options: ReasoningSplitOptions = {},
): {reasoning: string; content: string} {
  const splitter = new ReasoningStreamSplitter(tags, options);
  splitter.feed(text);
  splitter.flush();
  return {reasoning: splitter.reasoning, content: splitter.content};
}
