import {
  DEFAULT_CONTEXT_POLICY,
  MIN_SUMMARIZE_PARAMS,
  SUMMARY_FRAME_TOKENS,
  applyCompaction,
  groupTurns,
  planCompaction,
  resolveStrategy,
  type CompactionItem,
  type ContextPolicy,
} from '../policy';

// `n` user/assistant turns of `perMessage` tokens each.
const turns = (n: number, perMessage: number): CompactionItem[] =>
  Array.from({length: n}, () => [
    {role: 'user', tokens: perMessage},
    {role: 'assistant', tokens: perMessage},
  ]).flat();

const slide: ContextPolicy = {...DEFAULT_CONTEXT_POLICY, strategy: 'slide'};

describe('DEFAULT_CONTEXT_POLICY', () => {
  it('matches the spec', () => {
    expect(DEFAULT_CONTEXT_POLICY).toEqual({
      triggerRatio: 0.8,
      targetRatio: 0.5,
      keepLastTurns: 4,
      strategy: 'summarize',
      summaryMaxTokens: 256,
    });
  });
});

describe('planCompaction trigger', () => {
  it('does nothing below the trigger', () => {
    // 1000 ctx: trigger at 800. 7 turns x 2 x 50 + 99 fixed = 799.
    const plan = planCompaction({
      items: turns(7, 50),
      fixedTokens: 99,
      nCtx: 1000,
      policy: slide,
    });
    expect(plan.compact).toBe(false);
    expect(plan.drop).toEqual([]);
    expect(plan.promptTokens).toBe(799);
    expect(plan.triggerTokens).toBe(800);
  });

  it('compacts at the trigger', () => {
    const plan = planCompaction({
      items: turns(7, 50),
      fixedTokens: 100,
      nCtx: 1000,
      policy: slide,
    });
    expect(plan.compact).toBe(true);
    expect(plan.promptTokens).toBe(800);
  });

  it('counts the current summary toward the trigger', () => {
    const plan = planCompaction({
      items: turns(7, 50),
      fixedTokens: 50,
      summaryTokens: 50,
      nCtx: 1000,
      policy: slide,
    });
    expect(plan.compact).toBe(true);
  });

  it('does nothing without a known window', () => {
    expect(
      planCompaction({items: turns(50, 100), fixedTokens: 0, nCtx: 0}).compact,
    ).toBe(false);
  });
});

describe('planCompaction target', () => {
  it('drops the oldest turns until the prompt is at the target', () => {
    // 1000 ctx, target 500. 10 turns x 100 + 0 fixed = 1000.
    const plan = planCompaction({
      items: turns(10, 50),
      fixedTokens: 0,
      nCtx: 1000,
      policy: slide,
    });
    expect(plan.targetTokens).toBe(500);
    // Turns 0..4 go (indexes 0..9), turns 5..9 stay: 500 tokens.
    expect(plan.drop).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(plan.projectedTokens).toBe(500);
    expect(plan.reachedTarget).toBe(true);
  });

  it('reserves a full summary when it summarizes', () => {
    const plan = planCompaction({
      items: turns(20, 50),
      fixedTokens: 0,
      nCtx: 2000,
    });
    const reserve =
      DEFAULT_CONTEXT_POLICY.summaryMaxTokens + SUMMARY_FRAME_TOKENS;
    // Target 1000 - 288 reserve = 712 of history: 7 turns of 100.
    expect(plan.projectedTokens).toBe(reserve + 700);
    expect(plan.drop).toHaveLength(26);
  });

  it('replaces the old summary rather than adding to it', () => {
    const withOld = planCompaction({
      items: turns(20, 50),
      fixedTokens: 0,
      summaryTokens: 200,
      nCtx: 2000,
    });
    const reserve =
      DEFAULT_CONTEXT_POLICY.summaryMaxTokens + SUMMARY_FRAME_TOKENS;
    expect(withOld.projectedTokens).toBe(reserve + 700);
  });

  it('keeps the old summary when it slides', () => {
    const plan = planCompaction({
      items: turns(10, 50),
      fixedTokens: 0,
      summaryTokens: 100,
      nCtx: 1000,
      policy: slide,
    });
    // 100 summary + 400 history = 500.
    expect(plan.projectedTokens).toBe(500);
  });
});

describe('planCompaction kept turns', () => {
  it('keeps the last 4 turns when dropping old ones is enough', () => {
    // 100 fixed + 6 turns of 160 = 1060. Dropping turns 0 and 1 leaves 740:
    // below the 800 trigger, so the last 4 turns stay though 740 > 500.
    const plan = planCompaction({
      items: turns(6, 80),
      fixedTokens: 100,
      nCtx: 1000,
      policy: slide,
    });
    expect(plan.drop).toEqual([0, 1, 2, 3]);
    expect(plan.projectedTokens).toBe(740);
    expect(plan.reachedTarget).toBe(false);
  });

  it('drops a kept turn only while the kept turns reach the trigger', () => {
    // 6 turns of 200 = 1200. Old turns 0 and 1 go: 800, still at the trigger,
    // so the oldest kept turn goes too (600), and no more.
    const plan = planCompaction({
      items: turns(6, 100),
      fixedTokens: 0,
      nCtx: 1000,
      policy: slide,
    });
    expect(plan.drop).toEqual([0, 1, 2, 3, 4, 5]);
    expect(plan.projectedTokens).toBe(600);
  });

  it('drops kept turns too when they alone would fill the window', () => {
    // Long recent turns: 4 kept turns of 600 each in a 1000 window.
    const items = turns(4, 300);
    const plan = planCompaction({
      items,
      fixedTokens: 50,
      nCtx: 1000,
      policy: slide,
    });
    expect(plan.compact).toBe(true);
    // Below the trigger, so the reply has room; oldest first, so the newest
    // turn survives.
    expect(plan.projectedTokens).toBe(650);
    expect(plan.projectedTokens).toBeLessThan(plan.triggerTokens);
    expect(plan.drop).toEqual([0, 1, 2, 3, 4, 5]);
  });
});

describe('planCompaction pinned rule', () => {
  it('keeps a pinned turn however old', () => {
    const items = turns(10, 50);
    items[2] = {...items[2], pinned: true}; // turn 1's user message
    const plan = planCompaction({
      items,
      fixedTokens: 0,
      nCtx: 1000,
      policy: slide,
    });
    expect(plan.drop).not.toContain(2);
    // Its assistant reply stays with it.
    expect(plan.drop).not.toContain(3);
    // An extra turn goes instead to reach the target.
    expect(plan.drop).toEqual([0, 1, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it('keeps a pinned recent turn in the last resort', () => {
    const items = turns(4, 300);
    items[1] = {...items[1], pinned: true};
    const plan = planCompaction({
      items,
      fixedTokens: 0,
      nCtx: 1000,
      policy: slide,
    });
    expect(plan.drop).not.toContain(0);
    expect(plan.drop).not.toContain(1);
  });

  it('does not compact when everything is pinned', () => {
    const items = turns(10, 50).map(item => ({...item, pinned: true}));
    const plan = planCompaction({
      items,
      fixedTokens: 0,
      nCtx: 1000,
      policy: slide,
    });
    expect(plan.compact).toBe(false);
  });
});

describe('groupTurns', () => {
  it('keeps tool calls and tool replies in their turn', () => {
    const items: CompactionItem[] = [
      {role: 'assistant', tokens: 1}, // a greeting before any user message
      {role: 'user', tokens: 1},
      {role: 'assistant', tokens: 1},
      {role: 'tool', tokens: 1},
      {role: 'assistant', tokens: 1},
      {role: 'user', tokens: 1},
    ];
    expect(groupTurns(items)).toEqual([[0], [1, 2, 3, 4], [5]]);
  });

  it('drops a tool turn whole', () => {
    const items: CompactionItem[] = [
      {role: 'user', tokens: 100},
      {role: 'assistant', tokens: 100},
      {role: 'tool', tokens: 300},
      {role: 'assistant', tokens: 100},
      ...turns(4, 50),
    ];
    const plan = planCompaction({
      items,
      fixedTokens: 0,
      nCtx: 1000,
      policy: slide,
    });
    expect(plan.drop).toEqual([0, 1, 2, 3]);
  });
});

describe('applyCompaction', () => {
  it('splits items into kept and dropped, in order', () => {
    expect(applyCompaction(['a', 'b', 'c', 'd'], {drop: [0, 2]})).toEqual({
      kept: ['b', 'd'],
      dropped: ['a', 'c'],
    });
  });
});

describe('resolveStrategy', () => {
  it('slides for a model under 1B parameters', () => {
    expect(
      resolveStrategy(DEFAULT_CONTEXT_POLICY, MIN_SUMMARIZE_PARAMS - 1),
    ).toBe('slide');
    expect(resolveStrategy(DEFAULT_CONTEXT_POLICY, 500_000_000)).toBe('slide');
  });

  it('summarizes from 1B parameters', () => {
    expect(resolveStrategy(DEFAULT_CONTEXT_POLICY, MIN_SUMMARIZE_PARAMS)).toBe(
      'summarize',
    );
  });

  it('summarizes when the parameter count is unknown', () => {
    expect(resolveStrategy(DEFAULT_CONTEXT_POLICY, 0)).toBe('summarize');
    expect(resolveStrategy(DEFAULT_CONTEXT_POLICY, undefined)).toBe(
      'summarize',
    );
  });

  it('slides when the policy says so', () => {
    expect(resolveStrategy(slide, 8_000_000_000)).toBe('slide');
  });
});
