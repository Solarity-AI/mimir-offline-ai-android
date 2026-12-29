import type {JinjaFormattedChatResult, LlamaContext} from 'llama.rn';

import type {
  CompletionEngine,
  CompletionStreamData,
} from '../../utils/completionTypes';
import {stopQuietly} from '../../utils/stopQuietly';
import {readChatReply, replyStops} from './chatReply';

// Leave space for native's forced closing message and the template delimiter.
const CLOSE_ALLOWANCE = 64;

/**
 * llama.rn counts all generated tokens against n_predict, even while the
 * template has its reasoning channel open. Count answer updates separately
 * and keep a bounded native backstop for models that never switch channels.
 * Only wraps text chat. Summaries, tools and server APIs have their own limits.
 */
export function localChatEngine(
  engine: CompletionEngine,
  {
    signal,
    mayThink,
    room,
    template,
    tokenizer,
  }: {
    signal: AbortSignal;
    mayThink: boolean;
    room?: number;
    template?: JinjaFormattedChatResult;
    tokenizer?: Pick<LlamaContext, 'tokenize' | 'detokenize'>;
  },
): CompletionEngine {
  const trimmedStart = template?.thinking_start_tag?.trim();
  const trimmedEnd = template?.thinking_end_tag?.trim();
  const tags =
    trimmedStart && trimmedEnd
      ? {open: trimmedStart, close: trimmedEnd}
      : undefined;
  return {
    stopCompletion: () => engine.stopCompletion(),
    async completion(params, callback) {
      if (!callback) {
        return engine.completion(params);
      }
      const native = {...params};
      if (tags) {
        native.stop = replyStops(params.stop, tags.open, tags.close);
      }
      const limit = params.n_predict ?? -1;
      const budget = params.thinking_budget_tokens;
      if ((tags || mayThink) && budget != null && budget >= 0) {
        // A near-full prompt can leave less room than the normal minimum
        // thinking budget. Keep the answer and a closing delimiter first.
        const reserve = limit > 0 ? limit : 128;
        const available =
          room == null ? budget : Math.max(0, room - reserve - CLOSE_ALLOWANCE);
        native.thinking_budget_tokens = Math.min(budget, available);
        if (limit > 0) {
          native.n_predict =
            limit + native.thinking_budget_tokens + CLOSE_ALLOWANCE;
        }
      }

      const hasAnswerLimit = limit > 0 && native.n_predict !== limit;
      let content = '';
      let reasoning = '';
      let answerTokens = 0;
      let reachedLimit = false;
      const publish = (data: CompletionStreamData, final = false) => {
        if (signal.aborted || reachedLimit) {
          return;
        }
        // A raw prefix can itself be reasoning when the prompt opened the
        // block. Wait for a parsed channel or a complete final snapshot.
        const rawOnly =
          !data.reasoning_content &&
          (!data.content || data.content === data.accumulated_text);
        if (!final && !data.content && !data.reasoning_content && !tags) {
          return;
        }
        const next = readChatReply({
          tags: rawOnly ? tags : undefined,
          forcedOpen: rawOnly && template?.thinking_forced_open,
          text: data.accumulated_text,
          content: data.content,
          reasoningContent:
            data.reasoning_content ??
            (!tags && !data.content ? reasoning : undefined),
          partial: true,
          flush: final,
        });
        // llama.rn snapshots can omit either field during a partial parse.
        const addedAnswer = !!next.content && next.content !== content;
        if (!addedAnswer && (!next.reasoning || next.reasoning === reasoning)) {
          return;
        }
        if (addedAnswer && !final) {
          answerTokens++;
        }
        content = next.content || content;
        reasoning = next.reasoning || reasoning;
        callback({...data, content, reasoning_content: reasoning});
        if (hasAnswerLimit && answerTokens >= limit) {
          reachedLimit = true;
          stopQuietly(() => engine.stopCompletion());
        }
      };
      const result = await engine.completion(native, data => publish(data));
      if (
        !result ||
        signal.aborted ||
        (result.interrupted && !reachedLimit) ||
        result.tool_calls?.length
      ) {
        return result;
      }
      // A valid final parse can arrive after a missing or stale last chunk.
      // The step writer persists callbacks, not the completion metadata.
      if (!reachedLimit) {
        publish({...result, accumulated_text: result.text}, true);
      }
      // A callback can contain multiple tokens, including when the native
      // parser releases buffered text at the end. Check the final answer
      // with the loaded vocabulary, without charging for the thinking.
      if (
        hasAnswerLimit &&
        content &&
        tokenizer?.tokenize &&
        tokenizer.detokenize
      ) {
        try {
          const {tokens} = await tokenizer.tokenize(content);
          if (!signal.aborted && tokens.length > limit) {
            const prefix = await tokenizer.detokenize(tokens.slice(0, limit));
            const clipped = prefix.replace(/\uFFFD+$/u, '');
            if (!signal.aborted && clipped && content.startsWith(clipped)) {
              content = clipped;
              reachedLimit = true;
              callback({content, reasoning_content: reasoning});
            }
          }
        } catch {
          // Keep the streamed answer if the context was released mid-check.
        }
      }
      return {
        ...result,
        content,
        reasoning_content: reasoning || undefined,
        ...(reachedLimit
          ? {text: content, stopped_limit: 1, interrupted: false}
          : {}),
      };
    },
  };
}
