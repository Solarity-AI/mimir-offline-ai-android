import {Template} from '@huggingface/jinja';

import {assistant, user} from '../../../utils/chat';
import type {MessageType} from '../../../utils/types';
import type {CompletionEngine} from '../../../utils/completionTypes';
import {GenerationSlot} from '../../../store/generationLease';
import {loadTemplateFixtures} from '../../templates/__tests__/fixtures';
import {localHistory, advanceSummary} from '../localHistory';
import {afterAnswer, cancelIdleChat} from '../idleChat';
import {createTokenCounter} from '../tokens';
import {summaryBlock} from '../summary';

const nCtx = 2048;
const counter = createTokenCounter();
const pair = (i: number): MessageType.Any[] => [
  {
    id: 'a' + i,
    author: assistant,
    type: 'assistant_turn',
    steps: [
      {content: 'yes '.repeat(42), reasoningContent: 'never replay this'},
    ],
  },
  {
    id: 'u' + i,
    author: user,
    type: 'text',
    text:
      i === 1
        ? 'Remember my favorite fruit is mango.'
        : 'Question ' + i + ' about the garden. '.repeat(5),
  },
];

it.each([5, 50, 200])(
  'retains every stored row across %i offline turns',
  async count => {
    const rows: MessageType.Any[] = [];
    const summarize = jest.fn(async ({transcript, previousSummary}) => {
      expect(transcript).not.toContain('never replay this');
      expect(previousSummary || transcript).toContain('mango');
      return 'The favorite fruit is mango.';
    });
    for (let i = 1; i <= count; i++) {
      const fit = await localHistory({rows, nCtx, counter, fixedTokens: 88});
      expect(fit.promptTokens).toBeLessThanOrEqual(nCtx * 0.67);
      if (i > 1) {
        expect(fit.entries[fit.entries.length - 1].id).toBe('a' + (i - 1));
        expect(fit.entries[0].messages[0].role).toBe('user');
      }
      if (i === 60 || i === 200) {
        expect(fit.summary).toContain('The favorite fruit is mango.');
        expect(fit.summary).toContain('Remember my favorite fruit is mango.');
      }
      rows.unshift(...pair(i));
      const saved = await advanceSummary({
        rows,
        nCtx,
        counter,
        summarize,
        signal: new AbortController().signal,
      });
      if (saved) {
        rows[rows.length - 1].metadata = {rollingSummary: saved};
      }
      expect(rows).toHaveLength(i * 2);
    }
    if (count > 5) {
      expect(summarize).toHaveBeenCalled();
      expect(summarize.mock.calls.length).toBeLessThan(count / 2);
    }
    expect(rows[rows.length - 1]).toMatchObject({
      text: 'Remember my favorite fruit is mango.',
    });
  },
);

it('preserves a bounded prompt when summarization fails or a previous answer alone fills the window', async () => {
  const rows = pair(1);
  (rows[0] as MessageType.AssistantTurn).steps[0].content = 'word '.repeat(
    6000,
  );
  const summarize = jest.fn(async () => '');
  expect(
    await advanceSummary({
      rows,
      nCtx,
      counter,
      summarize,
      signal: new AbortController().signal,
    }),
  ).toBeUndefined();
  const result = await localHistory({rows, nCtx, counter, fixedTokens: 64});
  expect(result.entries).toHaveLength(0);
  expect(result.summary).toContain('mango');
  expect(result.promptTokens).toBeGreaterThanOrEqual(
    64 + (await counter.countText(summaryBlock(result.summary))),
  );
  expect(result.promptTokens).toBeLessThanOrEqual(nCtx * 0.67);
  expect(rows).toHaveLength(2);
});

describe('Unicode at the edge of the local context', () => {
  it.each([
    {label: 'opening excerpt', nCtx: 4096, unitCost: 1, limit: 240},
    {label: 'token budget', nCtx: 1024, unitCost: 1, limit: 204},
    {label: 'initial summary bound', nCtx: 1024, unitCost: 10, limit: 1632},
  ])(
    'keeps complete characters at the $label',
    async ({nCtx: size, unitCost, limit}) => {
      const rows = pair(1);
      const isOpening = limit === 240;
      const prefix = isOpening ? '' : 'Opening message: Start\n';
      const before = 'x'.repeat(limit - prefix.length - 1);
      const text = before + '🧩 more';
      const question = rows[1];
      if (question.type !== 'text') {
        throw new Error('Expected text');
      }
      question.text = isOpening ? text : 'Start';
      question.metadata = {
        rollingSummary: {text: isOpening ? 'Saved' : text, throughId: 'a1'},
      };
      const counted: string[] = [];
      const result = await localHistory({
        rows,
        nCtx: size,
        fixedTokens: 64,
        counter: {
          ...counter,
          countText: async value => {
            counted.push(value);
            return Math.ceil(value.length / unitCost);
          },
        },
      });
      expect(result.summary).toContain(before);
      for (const value of [...counted, result.summary]) {
        expect(value).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
      }
      expect(result.promptTokens).toBeLessThanOrEqual(Math.floor(size * 0.67));
    },
  );

  it('preserves an emoji that fits exactly at the end of the opening excerpt', async () => {
    const rows = pair(1);
    const question = rows[1];
    if (question.type !== 'text') {
      throw new Error('Expected text');
    }
    question.text = 'x'.repeat(238) + '🧩 more';
    question.metadata = {rollingSummary: {throughId: 'a1', text: 'Saved'}};
    const {summary} = await localHistory({
      rows,
      nCtx,
      fixedTokens: 64,
      counter,
    });
    expect(summary).toContain('🧩');
    expect(summary).not.toContain('more');
  });
});

it('does not reuse memory after an edit removes its boundary', async () => {
  const rows = pair(1);
  rows[1].metadata = {rollingSummary: {text: 'obsolete', throughId: 'deleted'}};
  expect(
    (await localHistory({rows, nCtx, counter, fixedTokens: 64})).summary,
  ).toBe('');
});

describe('a question without an answer', () => {
  const [a1, u1] = pair(1);
  const [, u2] = pair(2);
  const [a3, u3] = pair(3);
  const [, u4] = pair(4);
  const history = (rows: MessageType.Any[]) =>
    localHistory({rows, nCtx, counter, fixedTokens: 88});

  it('is left out, so questions and answers alternate', async () => {
    const {entries} = await history([u4, a3, u3, u2, a1, u1]);
    expect(entries.map(({id}) => id)).toEqual(['u1', 'a1', 'u3', 'a3']);
  });

  it.each(['gemma3', 'mistral'])(
    'does not break the next question with the chat template of %s',
    async family => {
      const {chatTemplate, bosToken, eosToken} = loadTemplateFixtures().find(
        fixture => fixture.family === family,
      )!;
      const {entries} = await history([u2, a1, u1]);
      const prompt = new Template(chatTemplate).render({
        messages: [
          ...entries.flatMap(({messages}) => messages),
          {role: 'user', content: 'And now?'},
        ],
        bos_token: bosToken,
        eos_token: eosToken,
        add_generation_prompt: true,
      });
      expect(prompt).toContain('mango');
      expect(prompt).toContain('And now?');
    },
  );
});

describe('idle model work', () => {
  const engine = {} as CompletionEngine;
  let slot: GenerationSlot;
  beforeEach(() => {
    jest.useFakeTimers();
    slot = new GenerationSlot();
  });
  afterEach(() => {
    cancelIdleChat();
    jest.useRealTimers();
  });

  it('never runs alongside an answer or on a replacement engine', async () => {
    const work = jest.fn();
    const lease = slot.tryAcquire(() => engine)!;
    afterAnswer(engine, () => slot.tryAcquire(() => engine), work);
    await jest.runOnlyPendingTimersAsync();
    lease.end();
    afterAnswer(
      engine,
      () => slot.tryAcquire(() => ({}) as CompletionEngine),
      work,
    );
    await jest.runOnlyPendingTimersAsync();
    expect(work).not.toHaveBeenCalled();
    expect(slot.isBusy).toBe(false);
  });

  it('yields to a new send before or during summarization', async () => {
    const work = jest.fn();
    afterAnswer(engine, () => slot.tryAcquire(() => engine), work);
    cancelIdleChat();
    await jest.runOnlyPendingTimersAsync();
    expect(work).not.toHaveBeenCalled();
    afterAnswer(
      engine,
      () => slot.tryAcquire(() => engine),
      async lease =>
        new Promise<void>(resolve =>
          lease.signal.addEventListener('abort', () => resolve()),
        ),
    );
    await jest.runOnlyPendingTimersAsync();
    expect(slot.isBusy).toBe(true);
    cancelIdleChat();
    const next = await slot.acquire(
      async () => {},
      () => engine,
    );
    expect(next?.signal.aborted).toBe(false);
    next?.end();
  });
});

it('leaves the source numbers of earlier answers out, only where they are sources', async () => {
  const turn = (
    id: string,
    metadata?: Record<string, unknown>,
  ): MessageType.Any[] => [
    {
      id: 'a' + id,
      author: assistant,
      type: 'assistant_turn',
      steps: [{content: 'It costs $40 [1].'}],
      metadata,
    },
    {id: 'u' + id, author: user, type: 'text', text: 'What is [1]?'},
  ];
  const {entries} = await localHistory({
    rows: [...turn('2', {sources: [{index: 1}]}), ...turn('1')],
    nCtx,
    counter,
    fixedTokens: 0,
  });
  expect(
    entries.flatMap(({messages}) => messages.map(({content}) => content)),
  ).toEqual([
    'What is [1]?',
    'It costs $40 [1].',
    'What is [1]?',
    'It costs $40.',
  ]);
});
