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

/** The smallest budget a small context scales down to. */
export const MIN_THINKING_BUDGET_TOKENS = 128;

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
 * The default budget for a context window: half the room the prompt leaves,
 * so thinking can never take the whole reply, between
 * `MIN_THINKING_BUDGET_TOKENS` and `DEFAULT_THINKING_BUDGET_TOKENS`. With an
 * unknown window it is `DEFAULT_THINKING_BUDGET_TOKENS`.
 *
 * At the 2048-token default context a 4096 budget would never fire before the
 * context is full; scaled, an empty chat thinks for at most about 1000 tokens.
 */
export function thinkingBudgetForContext(
  nCtx: number | undefined,
  promptTokens = 0,
): number {
  if (typeof nCtx !== 'number' || !Number.isFinite(nCtx) || nCtx <= 0) {
    return DEFAULT_THINKING_BUDGET_TOKENS;
  }
  const safePrompt =
    typeof promptTokens === 'number' && Number.isFinite(promptTokens)
      ? Math.max(0, promptTokens)
      : 0;
  const room = Math.max(0, nCtx - safePrompt);
  return Math.min(
    DEFAULT_THINKING_BUDGET_TOKENS,
    Math.max(MIN_THINKING_BUDGET_TOKENS, Math.floor(room / 2)),
  );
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
 * `defaultBudget` applies (`DEFAULT_THINKING_BUDGET_TOKENS` unless the caller
 * scaled it with `thinkingBudgetForContext`). The message defaults to
 * `THINKING_BUDGET_MESSAGE`.
 */
export function withThinkingBudget<T extends ApiCompletionParams>(
  params: T,
  defaultBudget: number = DEFAULT_THINKING_BUDGET_TOKENS,
): T {
  const {
    thinking_budget_tokens: requested,
    thinking_budget_message: message,
    ...rest
  } = params;
  const fallback =
    typeof defaultBudget === 'number' && Number.isFinite(defaultBudget)
      ? Math.floor(defaultBudget)
      : DEFAULT_THINKING_BUDGET_TOKENS;
  const budget =
    typeof requested === 'number' && Number.isFinite(requested)
      ? Math.floor(requested)
      : fallback;
  if (budget < 0) {
    return rest as T;
  }
  return {
    ...rest,
    thinking_budget_tokens: budget,
    thinking_budget_message: message ?? THINKING_BUDGET_MESSAGE,
  } as T;
}
