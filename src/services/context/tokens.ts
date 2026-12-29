/**
 * Token counts for the context policy.
 *
 * The local path counts with the loaded model's own tokenizer
 * (`LlamaContext.tokenize`); without one (tests, a tokenizer error) a
 * conservative character estimate stands in. Counts are cached by text, so a
 * long chat only tokenizes its new messages on each send.
 */

import type {ChatMessage} from '../../utils/types';

/** Chat-template tokens around each message (role markers, separators). */
export const MESSAGE_OVERHEAD_TOKENS = 8;

/** Rough prompt cost of one attached image; real cost depends on the model. */
export const IMAGE_TOKEN_ESTIMATE = 768;

const MAX_CACHED_TEXTS = 4096;

/**
 * Character estimate: about 3 ASCII characters per token, and one token per
 * other character (CJK and other scripts often take one or more each).
 * Errs high, so compaction starts early rather than late.
 */
export function estimateTokens(text: string): number {
  let ascii = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) < 128) {
      ascii++;
    } else {
      other++;
    }
  }
  return Math.ceil(ascii / 3) + other;
}

export type Tokenize = (text: string) => Promise<{tokens: unknown[]}>;

export interface TokenCounter {
  countText(text: string): Promise<number>;
  countMessage(message: ChatMessage): Promise<number>;
}

/** Text the template renders for a message, without images. */
function messageText(message: ChatMessage): {text: string; images: number} {
  const parts: string[] = [];
  let images = 0;
  if (typeof message.content === 'string') {
    parts.push(message.content);
  } else if (Array.isArray(message.content)) {
    for (const part of message.content) {
      if (part.type === 'image_url') {
        images++;
      } else if (part.text) {
        parts.push(part.text);
      }
    }
  }
  if (message.tool_calls && message.tool_calls.length > 0) {
    parts.push(JSON.stringify(message.tool_calls));
  }
  // `reasoning_content` is left out: chat templates drop the reasoning of
  // earlier turns, so counting it would compact chats that still fit.
  return {text: parts.join('\n'), images};
}

/**
 * A counter backed by `tokenize` when given, the estimate otherwise or when
 * `tokenize` throws.
 */
export function createTokenCounter(tokenize?: Tokenize): TokenCounter {
  const cache = new Map<string, number>();
  const countText = async (text: string): Promise<number> => {
    if (!text) {
      return 0;
    }
    const cached = cache.get(text);
    if (cached !== undefined) {
      return cached;
    }
    let count: number;
    if (tokenize) {
      // A temporary fallback must not replace a successful concurrent count
      // or prevent the next send from trying the model again.
      try {
        const result = await tokenize(text);
        if (!Array.isArray(result?.tokens)) {
          return estimateTokens(text);
        }
        count = result.tokens.length;
      } catch {
        return estimateTokens(text);
      }
    } else {
      count = estimateTokens(text);
    }
    if (cache.size >= MAX_CACHED_TEXTS) {
      cache.clear();
    }
    cache.set(text, count);
    return count;
  };
  return {
    countText,
    async countMessage(message) {
      const {text, images} = messageText(message);
      return (
        MESSAGE_OVERHEAD_TOKENS +
        (await countText(text)) +
        images * IMAGE_TOKEN_ESTIMATE
      );
    },
  };
}
