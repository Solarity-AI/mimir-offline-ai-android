import type {ChatMessage} from '../../../utils/types';
import {
  compactHistory,
  type CompactionMemory,
  type HistoryEntry,
  type SummaryRequest,
} from '../compactHistory';
import {historyMessages} from '../chatHistory';
import {DEFAULT_CONTEXT_POLICY} from '../policy';
import {
  SUMMARY_HEADING,
  SUMMARY_REQUEST_OVERHEAD_TOKENS,
  buildSummaryMessages,
  summaryBlock,
} from '../summary';
import {createTokenCounter, estimateTokens} from '../tokens';

// Text of exactly `n` estimated tokens ("ab " is 3 ASCII characters).
const words = (n: number) => 'ab '.repeat(n);

// The model's own count of a prompt: ChatML rendering, estimated. Independent
// of the counter's per-message overhead.
const realPromptTokens = (messages: ChatMessage[]) =>
  estimateTokens(
    messages
      .map(
        m =>
          `<|im_start|>${m.role}\n${
            typeof m.content === 'string' ? m.content : ''
          }<|im_end|>\n`,
      )
      .join('') + '<|im_start|>assistant\n',
  );

const SYSTEM = 'You are a helpful assistant.';

const turnEntries = (i: number, userTokens: number, replyTokens: number) => [
  {
    id: `u${i}`,
    messages: [{role: 'user', content: words(userTokens)} as ChatMessage],
  },
  {
    id: `a${i}`,
    messages: [{role: 'assistant', content: words(replyTokens)} as ChatMessage],
  },
];

const history = (n: number, userTokens = 50, replyTokens = 150) =>
  Array.from({length: n}, (_, i) =>
    turnEntries(i, userTokens, replyTokens),
  ).flat() as HistoryEntry[];

// The same assembly the chat hook does: one system message carrying the
// summary, the kept history, then the message being sent.
const assemble = (
  entries: HistoryEntry[],
  summary: string,
  user: ChatMessage,
): ChatMessage[] => [
  {
    role: 'system',
    content: summary ? `${SYSTEM}\n\n${summaryBlock(summary)}` : SYSTEM,
  },
  ...historyMessages(entries),
  user,
];

const fixedTokensFor = async (
  counter: ReturnType<typeof createTokenCounter>,
  user: ChatMessage,
) =>
  (await counter.countText(SYSTEM)) + (await counter.countMessage(user)) + 16;

const run = async (
  entries: HistoryEntry[],
  options: {
    nCtx?: number;
    memory?: CompactionMemory;
    summarize?: (request: SummaryRequest) => Promise<string>;
    modelParams?: number;
    userTokens?: number;
  } = {},
) => {
  const counter = createTokenCounter();
  const user: ChatMessage = {
    role: 'user',
    content: words(options.userTokens ?? 20),
  };
  return compactHistory({
    sessionId: 's1',
    entries,
    fixedTokens: await fixedTokensFor(counter, user),
    nCtx: options.nCtx ?? 2048,
    modelParams: options.modelParams ?? 3_000_000_000,
    counter,
    summarize: options.summarize,
    memory: options.memory ?? new Map(),
  });
};

describe('compactHistory', () => {
  it('sends the history unchanged below the trigger', async () => {
    const entries = history(3);
    const summarize = jest.fn();
    const memory: CompactionMemory = new Map();
    const result = await run(entries, {summarize, memory});
    expect(result.action).toBe('none');
    expect(result.entries).toEqual(entries);
    expect(result.summary).toBe('');
    expect(summarize).not.toHaveBeenCalled();
    expect(memory.size).toBe(0);
  });

  it('summarizes the dropped turns with the loaded model', async () => {
    const summarize = jest.fn(
      async (_: SummaryRequest) => 'The user asked about ab.',
    );
    const result = await run(history(12), {summarize});
    expect(result.action).toBe('summarized');
    expect(result.summary).toBe('The user asked about ab.');
    expect(result.droppedNow).toBeGreaterThan(0);
    // Whole turns go, oldest first: what is left starts on a user message.
    expect(result.entries[0].messages[0].role).toBe('user');
    expect(result.entries[result.entries.length - 1].id).toBe('a11');
    // The transcript holds the dropped turns, newest last.
    const transcript = summarize.mock.calls[0][0].transcript;
    expect(transcript).toContain('User: ab');
    expect(transcript.split('\n').pop()).toMatch(/^Assistant: ab/);
    expect(result.promptTokens).toBeLessThanOrEqual(Math.floor(2048 * 0.5));
  });

  it('keeps the start of a dropped line larger than the summary budget (#295)', async () => {
    // A long tool result at a 4,096-token context: the newest dropped line
    // alone is over the budget, which used to leave an empty transcript. It
    // would still fit the context, so a cut at that limit leaves it whole.
    const nCtx = 4096;
    const budget =
      nCtx -
      DEFAULT_CONTEXT_POLICY.summaryMaxTokens -
      SUMMARY_REQUEST_OVERHEAD_TOKENS;
    const entries = [
      ...history(2),
      ...turnEntries(2, 50, 3800),
      ...turnEntries(3, 50, 150),
    ] as HistoryEntry[];
    const summarize = jest.fn(async (_: SummaryRequest) => 'Long answer.');
    const result = await run(entries, {summarize, nCtx});
    expect(summarize).toHaveBeenCalledTimes(1);
    expect(result.action).toBe('summarized');
    const transcript = summarize.mock.calls[0][0].transcript;
    expect(transcript).toMatch(/^Assistant: ab ab/);
    expect(estimateTokens(transcript)).toBeLessThan(budget);
    expect(transcript.endsWith(' …')).toBe(true);
  });

  it('slides when the summary fails', async () => {
    const summarize = jest.fn(async () => {
      throw new Error('engine busy');
    });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await run(history(12), {summarize});
    warn.mockRestore();
    expect(result.action).toBe('slid');
    expect(result.summary).toBe('');
    expect(result.droppedNow).toBeGreaterThan(0);
  });

  it('remembers nothing when the send is stopped during the summary', async () => {
    const controller = new AbortController();
    const memory: CompactionMemory = new Map();
    const counter = createTokenCounter();
    const user: ChatMessage = {role: 'user', content: 'next'};
    await expect(
      compactHistory({
        sessionId: 's1',
        entries: history(12),
        fixedTokens: await fixedTokensFor(counter, user),
        nCtx: 2048,
        counter,
        memory,
        signal: controller.signal,
        summarize: async () => {
          controller.abort();
          throw new Error('summary aborted');
        },
      }),
    ).rejects.toThrow();
    expect(memory.size).toBe(0);
  });

  it('slides when the summary comes back empty or only thinking', async () => {
    const result = await run(history(12), {
      summarize: async () => '<think>hmm</think>  ',
    });
    expect(result.action).toBe('slid');
    expect(result.summary).toBe('');
  });

  it('slides without asking a model under 1B parameters', async () => {
    const summarize = jest.fn(async () => 'summary');
    const result = await run(history(12), {
      summarize,
      modelParams: 600_000_000,
    });
    expect(result.action).toBe('slid');
    expect(summarize).not.toHaveBeenCalled();
  });

  it('reuses its compaction on the next send instead of summarizing again', async () => {
    const memory: CompactionMemory = new Map();
    const summarize = jest.fn(async () => 'Summary one.');
    const first = await run(history(12), {summarize, memory});
    expect(first.action).toBe('summarized');

    const second = await run(history(13), {summarize, memory});
    expect(second.action).toBe('reused');
    expect(second.summary).toBe('Summary one.');
    expect(summarize).toHaveBeenCalledTimes(1);
    // Same prompt prefix: the same rows are still gone.
    expect(second.entries[0].id).toBe(first.entries[0].id);
  });

  it('folds the earlier summary into the next one', async () => {
    const memory: CompactionMemory = new Map();
    const summarize = jest
      .fn()
      .mockResolvedValueOnce('Summary one.')
      .mockResolvedValueOnce('Summary two.');
    await run(history(12), {summarize, memory});
    let next = await run(history(13), {summarize, memory});
    for (let n = 14; next.action === 'reused' && n < 40; n++) {
      next = await run(history(n), {summarize, memory});
    }
    expect(next.action).toBe('summarized');
    expect(next.summary).toBe('Summary two.');
    expect(summarize.mock.calls[1][0].previousSummary).toBe('Summary one.');
  });

  it('forgets its compaction when the window changes', async () => {
    const memory: CompactionMemory = new Map();
    await run(history(12), {summarize: async () => 'S.', memory});
    const larger = await run(history(12), {nCtx: 16384, memory});
    expect(larger.action).toBe('none');
    expect(larger.entries).toHaveLength(24);
    expect(memory.size).toBe(0);
  });

  it('forgets its compaction when the dropped rows are gone', async () => {
    const memory: CompactionMemory = new Map();
    await run(history(12), {summarize: async () => 'S.', memory});
    const fresh = await run(history(2), {memory});
    expect(fresh.action).toBe('none');
    expect(fresh.summary).toBe('');
  });

  it('keeps a pinned row and its turn', async () => {
    const entries = history(12);
    entries[0] = {...entries[0], pinned: true};
    const result = await run(entries, {summarize: async () => 'S.'});
    expect(result.entries[0].id).toBe('u0');
    expect(result.entries[1].id).toBe('a0');
    expect(result.droppedNow).toBeGreaterThan(0);
  });

  it('restores a previously dropped turn when the user pins it later', async () => {
    const memory: CompactionMemory = new Map();
    const summarize = jest.fn(async () => 'S.');
    const initial = history(12);
    const first = await run(initial, {summarize, memory});
    expect(first.action).toBe('summarized');
    expect(first.entries.some(entry => entry.id === 'u0')).toBe(false);

    const withPin = initial.map(entry =>
      entry.id === 'u0' ? {...entry, pinned: true} : entry,
    );
    const second = await run(withPin, {summarize, memory});
    expect(second.entries.some(entry => entry.id === 'u0')).toBe(true);
    expect(second.entries.some(entry => entry.id === 'a0')).toBe(true);
  });

  it('forgets its compaction when an earlier dropped row is deleted', async () => {
    const memory: CompactionMemory = new Map();
    const summarize = jest.fn(async () => 'S.');
    const initial = history(12);
    const first = await run(initial, {summarize, memory});
    expect(first.action).toBe('summarized');
    expect(memory.get('s1')?.droppedIds.length).toBeGreaterThan(2);

    // Delete the oldest dropped turn while keeping the newest dropped row.
    const withoutOldest = initial.filter(
      entry => entry.id !== 'u0' && entry.id !== 'a0',
    );
    const second = await run(withoutOldest, {summarize, memory});
    expect(second.action).not.toBe('reused');
    expect(summarize).toHaveBeenCalledTimes(2);
  });

  it('keeps the summary request inside the window for a huge history', async () => {
    const requests: SummaryRequest[] = [];
    const result = await run(history(200), {
      nCtx: 2048,
      summarize: async request => {
        requests.push(request);
        return 'S.';
      },
    });
    expect(result.action).toBe('summarized');
    const request = buildSummaryMessages(
      requests[0].transcript,
      requests[0].previousSummary,
    );
    expect(realPromptTokens(request) + 256).toBeLessThanOrEqual(2048);
    // The newest dropped turns made it in.
    expect(requests[0].transcript.length).toBeGreaterThan(0);
  });
});

describe('a 40-turn chat never stops on "context full"', () => {
  // Plays the app and the model: each send compacts, builds the prompt and
  // "generates" a reply. The fake model fails the way llama.rn does when the
  // prompt plus the reply would not fit the window.
  const simulate = async ({
    nCtx,
    modelParams = 3_000_000_000,
    summarize,
  }: {
    nCtx: number;
    modelParams?: number;
    summarize?: (request: SummaryRequest) => Promise<string>;
  }) => {
    const memory: CompactionMemory = new Map();
    const counter = createTokenCounter();
    const entries: HistoryEntry[] = [];
    const actions: string[] = [];
    let peak = 0;
    for (let turn = 0; turn < 40; turn++) {
      // Uneven turns: user 20..140 tokens, replies 120..420 tokens.
      const userTokens = 20 + ((turn * 37) % 120);
      const replyTokens = 120 + ((turn * 53) % 300);
      const user: ChatMessage = {role: 'user', content: words(userTokens)};
      const result = await compactHistory({
        sessionId: 'chat',
        entries,
        fixedTokens: await fixedTokensFor(counter, user),
        nCtx,
        modelParams,
        counter,
        summarize,
        memory,
      });
      actions.push(result.action);
      const prompt = assemble(result.entries, result.summary, user);
      const used = realPromptTokens(prompt) + replyTokens;
      peak = Math.max(peak, used);
      if (used > nCtx) {
        throw new Error(`Context is full at turn ${turn + 1} (${used})`);
      }
      entries.push(
        {id: `u${turn}`, messages: [user]},
        {
          id: `a${turn}`,
          messages: [{role: 'assistant', content: words(replyTokens)}],
        },
      );
    }
    return {actions, peak};
  };

  const summarizer = jest.fn(async ({previousSummary}: SummaryRequest) =>
    // A full-length summary every time, to test the worst case.
    previousSummary ? words(250) : words(200),
  );

  beforeEach(() => summarizer.mockClear());

  it('summarizes at ctx 4096', async () => {
    const {actions, peak} = await simulate({nCtx: 4096, summarize: summarizer});
    expect(peak).toBeLessThanOrEqual(4096);
    expect(actions).toContain('summarized');
    // Sticky: summaries only when the trigger is reached again, not each send.
    expect(summarizer.mock.calls.length).toBeLessThan(15);
    expect(actions.filter(a => a === 'reused').length).toBeGreaterThan(10);
  });

  it('slides at ctx 4096 for a model under 1B', async () => {
    const {actions, peak} = await simulate({
      nCtx: 4096,
      modelParams: 500_000_000,
      summarize: summarizer,
    });
    expect(peak).toBeLessThanOrEqual(4096);
    expect(actions).toContain('slid');
    expect(summarizer).not.toHaveBeenCalled();
  });

  it('slides at ctx 4096 when every summary fails', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const {actions, peak} = await simulate({
      nCtx: 4096,
      summarize: async () => {
        throw new Error('no');
      },
    });
    warn.mockRestore();
    expect(peak).toBeLessThanOrEqual(4096);
    expect(actions).toContain('slid');
  });

  it('keeps going at the 2048 default context', async () => {
    const {peak} = await simulate({nCtx: 2048, summarize: summarizer});
    expect(peak).toBeLessThanOrEqual(2048);
  });

  it('would stop on "context full" without the policy', async () => {
    // Control: the same chat sent whole overflows 4096 well before turn 40.
    let total = 0;
    let overflowAt = -1;
    for (let turn = 0; turn < 40 && overflowAt < 0; turn++) {
      total += 20 + ((turn * 37) % 120) + 120 + ((turn * 53) % 300);
      if (total > 4096) {
        overflowAt = turn + 1;
      }
    }
    expect(overflowAt).toBeGreaterThan(0);
    expect(overflowAt).toBeLessThan(40);
  });

  it('puts the summary under its heading in the system message', async () => {
    const memory: CompactionMemory = new Map();
    const user: ChatMessage = {role: 'user', content: 'next'};
    const counter = createTokenCounter();
    const result = await compactHistory({
      sessionId: 's',
      entries: history(12),
      fixedTokens: await fixedTokensFor(counter, user),
      nCtx: 2048,
      counter,
      summarize: async () => 'Earlier: ab.',
      memory,
    });
    const prompt = assemble(result.entries, result.summary, user);
    expect(prompt.filter(m => m.role === 'system')).toHaveLength(1);
    expect(prompt[0].content).toContain(`${SUMMARY_HEADING}\nEarlier: ab.`);
    expect(prompt[1].role).toBe('user');
  });
});
