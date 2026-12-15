/**
 * Thinking budget: a reasoning model that has not closed its thinking block
 * after N generated tokens gets the block closed for it and is asked for the
 * answer, so a reply never "thinks forever".
 *
 * On the local path llama.rn enforces it natively: with `thinking_budget_tokens`
 * set and the chat template exposing thinking tags, the sampler forces
 * `thinking_budget_message` plus the close tag once the budget is spent, and
 * the model continues with its answer. Remote engines pick their params from
 * an allowlist, so these keys never reach a server.
 */

import type {ApiCompletionParams} from '../../utils/completionTypes';

import type {ReasoningTags} from './reasoningSplit';

/** Tokens allowed inside the thinking block before it is closed. */
export const DEFAULT_THINKING_BUDGET_TOKENS = 4096;

/** Injected before the close tag when the budget is spent. */
export const THINKING_BUDGET_MESSAGE =
  '\n\nI have thought about this long enough. Time to give the final answer.\n';

/**
 * The text the engine emits to close an over-budget thinking block: the budget
 * message, then the family's close tag.
 */
export function forcedThinkingClose(tags: ReasoningTags): string {
  return THINKING_BUDGET_MESSAGE + tags.close;
}

/**
 * Returns `params` with the thinking budget set for a local completion.
 *
 * Applied whatever the thinking toggle says: some templates (Qwen3 Thinking
 * 2507) open the block in the prompt and think anyway, and the budget does
 * nothing for a reply that never opens a block or a template without tags.
 *
 * A finite `thinking_budget_tokens` already on the params (from a pal or
 * session setting) wins; a negative one turns the budget off; otherwise
 * `DEFAULT_THINKING_BUDGET_TOKENS` applies. The message defaults to
 * `THINKING_BUDGET_MESSAGE`.
 */
export function withThinkingBudget<T extends ApiCompletionParams>(
  params: T,
): T {
  const {
    thinking_budget_tokens: requested,
    thinking_budget_message: message,
    ...rest
  } = params;
  const budget =
    typeof requested === 'number' && Number.isFinite(requested)
      ? Math.floor(requested)
      : DEFAULT_THINKING_BUDGET_TOKENS;
  if (budget < 0) {
    return rest as T;
  }
  return {
    ...rest,
    thinking_budget_tokens: budget,
    thinking_budget_message: message ?? THINKING_BUDGET_MESSAGE,
  } as T;
}
