/**
 * Context policy: when a chat's prompt nears the context window, drop or
 * summarize old turns so the next reply still fits, instead of failing with
 * "Context is full".
 *
 * Pure and synchronous: the caller counts tokens and runs the summary; this
 * module only decides what to drop. Turns are compacted whole (a turn is a
 * user message and every assistant/tool message after it), so an assistant
 * tool call never loses its tool replies and the kept history still starts on
 * a user message with alternating roles.
 */

export type CompactionStrategy = 'summarize' | 'slide';

export interface ContextPolicy {
  /** Compact once the prompt uses this share of the context window. */
  triggerRatio: number;
  /** After compacting, the prompt should use at most this share. */
  targetRatio: number;
  /** The newest turns kept as they are, unless they alone overflow. */
  keepLastTurns: number;
  /** `summarize` replaces dropped turns with a summary; `slide` drops them. */
  strategy: CompactionStrategy;
  /** Longest summary the model may write, in tokens. */
  summaryMaxTokens: number;
}

export const DEFAULT_CONTEXT_POLICY: Readonly<ContextPolicy> = Object.freeze({
  triggerRatio: 0.8,
  targetRatio: 0.5,
  keepLastTurns: 4,
  strategy: 'summarize',
  summaryMaxTokens: 256,
});

/**
 * The share of the window that the prompt may fill in the default interface.
 * Beyond it, older messages are shortened for the model.
 */
export const LOCAL_HISTORY_SHARE = 0.67;

/** Models below this parameter count slide: their summaries are too weak. */
export const MIN_SUMMARIZE_PARAMS = 1_000_000_000;

/** Tokens the summary's heading adds around the summary text itself. */
export const SUMMARY_FRAME_TOKENS = 32;

/**
 * The strategy to run for a model. `slide` when the policy asks for it or the
 * model is known to be under 1B parameters. An unknown count (0 or missing,
 * before the GGUF metadata is read) keeps `summarize`: a failed summary falls
 * back to `slide` anyway.
 */
export function resolveStrategy(
  policy: Pick<ContextPolicy, 'strategy'>,
  modelParams: number | undefined,
): CompactionStrategy {
  if (policy.strategy === 'slide') {
    return 'slide';
  }
  if (
    typeof modelParams === 'number' &&
    modelParams > 0 &&
    modelParams < MIN_SUMMARIZE_PARAMS
  ) {
    return 'slide';
  }
  return 'summarize';
}

/** One history message as the planner sees it. */
export interface CompactionItem {
  role: string;
  tokens: number;
  /** A pinned message keeps its whole turn. */
  pinned?: boolean;
}

export interface CompactionPlanInput {
  /** The chat history, oldest first, without the system prompt. */
  items: readonly CompactionItem[];
  /**
   * Tokens always sent: the system prompt, tool definitions and the message
   * being sent now. Never dropped.
   */
  fixedTokens: number;
  /** Tokens the current summary of earlier turns takes, if there is one. */
  summaryTokens?: number;
  /** The context window in tokens. */
  nCtx: number;
  policy?: ContextPolicy;
}

export interface CompactionPlan {
  /** True when some history should be dropped before sending. */
  compact: boolean;
  /** Prompt tokens before compaction (history, fixed part and summary). */
  promptTokens: number;
  /** Prompt tokens at which compaction starts. */
  triggerTokens: number;
  /** Prompt tokens compaction aims for. */
  targetTokens: number;
  /** Indexes into `items` to drop, ascending. Empty when `compact` is false. */
  drop: number[];
  /**
   * Prompt tokens after the drop. With `summarize` this counts a full-length
   * summary in place of the old one; with `slide` it keeps the old summary.
   */
  projectedTokens: number;
  /** True when the projected prompt is at or below the target. */
  reachedTarget: boolean;
}

/** Splits history into turns: each starts at a user message. */
export function groupTurns(items: readonly CompactionItem[]): number[][] {
  const turns: number[][] = [];
  items.forEach((item, index) => {
    if (turns.length === 0 || item.role === 'user') {
      turns.push([index]);
    } else {
      turns[turns.length - 1].push(index);
    }
  });
  return turns;
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/**
 * Decides which history turns to drop.
 *
 * Nothing happens below `triggerRatio * nCtx`. Above it, the oldest turns
 * outside the last `keepLastTurns` go first, until the prompt is at or below
 * `targetRatio * nCtx`. Only if the prompt would still be at the trigger
 * (the kept turns alone nearly fill the window, so the reply would run out of
 * room) do the kept turns go too, oldest first, until it is below the
 * trigger. Pinned turns always stay.
 */
export function planCompaction(input: CompactionPlanInput): CompactionPlan {
  const policy = input.policy ?? DEFAULT_CONTEXT_POLICY;
  const {items, nCtx} = input;
  const fixedTokens = Math.max(0, input.fixedTokens);
  const summaryTokens = Math.max(0, input.summaryTokens ?? 0);
  const tokens = items.map(item => Math.max(0, item.tokens));
  const historyTokens = sum(tokens);
  const promptTokens = fixedTokens + summaryTokens + historyTokens;
  const triggerTokens = Math.floor(nCtx * policy.triggerRatio);
  const targetTokens = Math.floor(nCtx * policy.targetRatio);

  const none: CompactionPlan = {
    compact: false,
    promptTokens,
    triggerTokens,
    targetTokens,
    drop: [],
    projectedTokens: promptTokens,
    reachedTarget: promptTokens <= targetTokens,
  };
  if (!(nCtx > 0) || promptTokens < triggerTokens) {
    return none;
  }

  // A new summary replaces the old one; a slide keeps the old one as is.
  const summaryAfter =
    policy.strategy === 'summarize'
      ? policy.summaryMaxTokens + SUMMARY_FRAME_TOKENS
      : summaryTokens;
  const base = fixedTokens + summaryAfter;
  let remaining = historyTokens;

  const turns = groupTurns(items);
  const turnTokens = turns.map(turn => sum(turn.map(i => tokens[i])));
  const droppable = turns.map(turn => !turn.some(i => items[i].pinned));
  const keepFrom = Math.max(
    0,
    turns.length - Math.max(0, policy.keepLastTurns),
  );
  const dropped = new Set<number>();

  const dropTurns = (from: number, to: number, limit: number) => {
    for (let t = from; t < to && base + remaining > limit; t++) {
      if (droppable[t] && !dropped.has(t)) {
        dropped.add(t);
        remaining -= turnTokens[t];
      }
    }
  };

  // Old turns first, down to the target.
  dropTurns(0, keepFrom, targetTokens);
  // Last resort: the kept turns alone would leave no room for the reply.
  // Only down to below the trigger, so as much recent context as fits stays.
  if (base + remaining >= triggerTokens) {
    dropTurns(keepFrom, turns.length, triggerTokens - 1);
  }

  if (dropped.size === 0) {
    return none;
  }
  const drop = [...dropped].flatMap(t => turns[t]).sort((a, b) => a - b);
  const projectedTokens = base + remaining;
  return {
    compact: true,
    promptTokens,
    triggerTokens,
    targetTokens,
    drop,
    projectedTokens,
    reachedTarget: projectedTokens <= targetTokens,
  };
}

/** Splits `items` into the ones a plan keeps and the ones it drops. */
export function applyCompaction<T>(
  items: readonly T[],
  plan: Pick<CompactionPlan, 'drop'>,
): {kept: T[]; dropped: T[]} {
  const drop = new Set(plan.drop);
  const kept: T[] = [];
  const dropped: T[] = [];
  items.forEach((item, index) => {
    (drop.has(index) ? dropped : kept).push(item);
  });
  return {kept, dropped};
}
