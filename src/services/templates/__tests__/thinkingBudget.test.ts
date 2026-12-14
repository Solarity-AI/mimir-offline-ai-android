import {ReasoningStreamSplitter} from '../reasoningSplit';
import {
  DEFAULT_THINKING_BUDGET_TOKENS,
  THINKING_BUDGET_MESSAGE,
  forcedThinkingClose,
  withThinkingBudget,
} from '../thinkingBudget';

const THINK = {open: '<think>', close: '</think>'};

describe('withThinkingBudget', () => {
  it('sets the default budget and message when thinking is on', () => {
    expect(withThinkingBudget({n_predict: 10}, true)).toEqual({
      n_predict: 10,
      thinking_budget_tokens: DEFAULT_THINKING_BUDGET_TOKENS,
      thinking_budget_message: THINKING_BUDGET_MESSAGE,
    });
    expect(DEFAULT_THINKING_BUDGET_TOKENS).toBe(4096);
  });

  it('keeps a budget and message already on the params', () => {
    expect(
      withThinkingBudget(
        {thinking_budget_tokens: 256.7, thinking_budget_message: 'Stop.'},
        true,
      ),
    ).toEqual({thinking_budget_tokens: 256, thinking_budget_message: 'Stop.'});
  });

  it('turns the budget off for a negative value', () => {
    expect(
      withThinkingBudget({thinking_budget_tokens: -1, n_predict: 5}, true),
    ).toEqual({n_predict: 5});
  });

  it('falls back to the default for a value that is not a finite number', () => {
    expect(
      withThinkingBudget({thinking_budget_tokens: Number.NaN}, true)
        .thinking_budget_tokens,
    ).toBe(DEFAULT_THINKING_BUDGET_TOKENS);
  });

  it('removes the budget when thinking is off', () => {
    expect(
      withThinkingBudget(
        {thinking_budget_tokens: 100, thinking_budget_message: 'x', seed: 1},
        false,
      ),
    ).toEqual({seed: 1});
  });

  it('does not change the params it was given', () => {
    const params = {thinking_budget_tokens: 100};
    withThinkingBudget(params, false);
    expect(params).toEqual({thinking_budget_tokens: 100});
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
