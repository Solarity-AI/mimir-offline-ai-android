import type {ApiCompletionParams} from '../../../utils/completionTypes';

import {ReasoningStreamSplitter} from '../reasoningSplit';
import {
  DEFAULT_THINKING_BUDGET_TOKENS,
  MIN_THINKING_BUDGET_TOKENS,
  THINKING_BUDGET_MESSAGE,
  forcedThinkingClose,
  thinkingBudgetForContext,
  withThinkingBudget,
} from '../thinkingBudget';

const THINK = {open: '<think>', close: '</think>'};

describe('withThinkingBudget', () => {
  it('sets the default budget and message', () => {
    expect(withThinkingBudget({n_predict: 10})).toEqual({
      n_predict: 10,
      thinking_budget_tokens: DEFAULT_THINKING_BUDGET_TOKENS,
      thinking_budget_message: THINKING_BUDGET_MESSAGE,
    });
    expect(DEFAULT_THINKING_BUDGET_TOKENS).toBe(4096);
  });

  it('keeps a budget and message already on the params', () => {
    expect(
      withThinkingBudget({
        thinking_budget_tokens: 256.7,
        thinking_budget_message: 'Stop.',
      }),
    ).toEqual({thinking_budget_tokens: 256, thinking_budget_message: 'Stop.'});
  });

  it('turns the budget off for a negative value', () => {
    expect(
      withThinkingBudget({
        thinking_budget_tokens: -1,
        thinking_budget_message: 'x',
        n_predict: 5,
      }),
    ).toEqual({n_predict: 5});
  });

  it('falls back to the default for a value that is not a finite number', () => {
    expect(
      withThinkingBudget({thinking_budget_tokens: Number.NaN})
        .thinking_budget_tokens,
    ).toBe(DEFAULT_THINKING_BUDGET_TOKENS);
    expect(
      withThinkingBudget({} as ApiCompletionParams, Number.NaN)
        .thinking_budget_tokens,
    ).toBe(DEFAULT_THINKING_BUDGET_TOKENS);
    expect(
      withThinkingBudget({} as ApiCompletionParams, Number.POSITIVE_INFINITY)
        .thinking_budget_tokens,
    ).toBe(DEFAULT_THINKING_BUDGET_TOKENS);
  });

  it('does not change the params it was given', () => {
    const params = {thinking_budget_tokens: -1};
    withThinkingBudget(params);
    expect(params).toEqual({thinking_budget_tokens: -1});
  });
});

describe('thinkingBudgetForContext', () => {
  it('is the 4096 default for an unknown window', () => {
    expect(thinkingBudgetForContext(undefined)).toBe(4096);
    expect(thinkingBudgetForContext(0)).toBe(4096);
    expect(thinkingBudgetForContext(Number.NaN)).toBe(4096);
  });

  it('treats non-finite prompt token counts as zero', () => {
    expect(thinkingBudgetForContext(2048, Number.NaN)).toBe(1024);
    expect(thinkingBudgetForContext(2048, Number.POSITIVE_INFINITY)).toBe(1024);
    expect(thinkingBudgetForContext(2048, Number.NEGATIVE_INFINITY)).toBe(1024);
  });

  it('is half the room the prompt leaves', () => {
    // The 2048 default context: a 4096 budget would never fire before it fills.
    expect(thinkingBudgetForContext(2048)).toBe(1024);
    expect(thinkingBudgetForContext(2048, 1048)).toBe(500);
    expect(thinkingBudgetForContext(4096, 2048)).toBe(1024);
  });

  it('never goes above 4096', () => {
    expect(thinkingBudgetForContext(8192)).toBe(4096);
    expect(thinkingBudgetForContext(131072, 1000)).toBe(
      DEFAULT_THINKING_BUDGET_TOKENS,
    );
  });

  it('never goes below the minimum', () => {
    expect(thinkingBudgetForContext(2048, 2000)).toBe(
      MIN_THINKING_BUDGET_TOKENS,
    );
    expect(thinkingBudgetForContext(2048, 5000)).toBe(
      MIN_THINKING_BUDGET_TOKENS,
    );
  });

  it('feeds withThinkingBudget, where a set budget still wins', () => {
    expect(
      withThinkingBudget(
        {} as ApiCompletionParams,
        thinkingBudgetForContext(2048),
      ).thinking_budget_tokens,
    ).toBe(1024);
    expect(
      withThinkingBudget(
        {thinking_budget_tokens: 300},
        thinkingBudgetForContext(2048),
      ).thinking_budget_tokens,
    ).toBe(300);
  });
});

describe('thinking budget on a stream that never closes its block', () => {
  // Plays the engine's part: llama.rn forces the budget message and the close
  // tag once the block has used up the budget, then the model answers.
  const generate = (budget: number) => {
    const splitter = new ReasoningStreamSplitter(THINK);
    const emitted: string[] = [];
    const emit = (token: string) => {
      emitted.push(token);
      splitter.feed(token);
    };
    emit('<think>');
    let forced = false;
    for (let i = 0; i < budget * 3 && !forced; i++) {
      if (splitter.isThinking && splitter.thinkingTokens >= budget) {
        emit(forcedThinkingClose(THINK));
        forced = true;
      } else {
        emit(' hmm');
      }
    }
    for (const token of ['The', ' answer', ' is', ' 42', '.']) {
      emit(token);
    }
    splitter.flush();
    return {splitter, emitted, forced};
  };

  it('closes the block after the default budget and gets an answer', () => {
    const {splitter, emitted, forced} = generate(
      DEFAULT_THINKING_BUDGET_TOKENS,
    );
    expect(forced).toBe(true);
    // The open tag, the budget's worth of thinking, the forced close.
    expect(emitted.indexOf(forcedThinkingClose(THINK))).toBe(
      DEFAULT_THINKING_BUDGET_TOKENS + 1,
    );
    expect(splitter.isThinking).toBe(false);
    expect(splitter.content).toBe('The answer is 42.');
    expect(splitter.reasoning.endsWith(THINKING_BUDGET_MESSAGE.trim())).toBe(
      true,
    );
  });

  it('closes a small budget just as well', () => {
    const {splitter} = generate(8);
    expect(splitter.content).toBe('The answer is 42.');
    expect(splitter.reasoning).not.toContain('</think>');
  });
});
