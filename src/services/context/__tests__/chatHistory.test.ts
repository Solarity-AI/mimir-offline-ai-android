import {convertToChatMessages, user, assistant} from '../../../utils/chat';
import type {MessageType} from '../../../utils/types';

import {
  SUMMARY_THINKING_BUDGET_TOKENS,
  createEngineSummarizer,
  historyMessages,
  toHistoryEntries,
} from '../chatHistory';
import {
  cleanSummary,
  fitTranscript,
  transcriptLine,
  SUMMARY_HEADING,
} from '../summary';

const text = (
  id: string,
  author: {id: string},
  body: string,
  metadata?: Record<string, any>,
): MessageType.Text => ({
  id,
  author,
  createdAt: 0,
  type: 'text',
  text: body,
  ...(metadata ? {metadata} : {}),
});

// The store keeps rows newest first.
const rows: MessageType.Any[] = [
  text('m4', assistant, 'Paris.'),
  text('m3', user, 'Capital of France?', {pinned: true}),
  text('m2', assistant, ''),
  text('m1', user, 'Hi'),
];

describe('toHistoryEntries', () => {
  it('lists rows oldest first and flattens to the same messages', () => {
    const entries = toHistoryEntries(rows, false);
    expect(entries.map(e => e.id)).toEqual(['m1', 'm2', 'm3', 'm4']);
    expect(historyMessages(entries)).toEqual(
      convertToChatMessages(rows, false),
    );
  });

  it('marks rows pinned by their metadata', () => {
    const entries = toHistoryEntries(rows, false);
    expect(entries.filter(e => e.pinned).map(e => e.id)).toEqual(['m3']);
  });
});

describe('createEngineSummarizer', () => {
  const engine = () => ({
    completion: jest.fn(async () => ({
      text: '<think>x</think>Short summary.',
      content: 'Short summary.',
    })),
    stopCompletion: jest.fn(async () => {}),
  });

  it('asks for at most 256 tokens with thinking off and no tools', async () => {
    const e = engine();
    const summarize = createEngineSummarizer(e as any, {stop: ['</s>']});
    const reply = await summarize({
      transcript: 'User: hi',
      previousSummary: 'Before.',
    });
    expect(reply).toBe('Short summary.');
    const params = (e.completion.mock.calls[0] as any[])[0];
    expect(params.n_predict).toBe(256);
    expect(params.jinja).toBe(true);
    expect(params.enable_thinking).toBe(false);
    // A template that thinks anyway still leaves room for the summary.
    expect(params.thinking_budget_tokens).toBe(SUMMARY_THINKING_BUDGET_TOKENS);
    expect(params.thinking_budget_tokens).toBeLessThan(256);
    expect(params.chat_template_kwargs).toEqual({enable_thinking: false});
    expect(params.tools).toBeUndefined();
    expect(params.stop).toEqual(['</s>']);
    expect(params.messages[1].content).toContain('Before.');
    expect(params.messages[1].content).toContain('User: hi');
  });

  it('returns only the parsed answer, never raw thinking', async () => {
    const e = engine();
    // A template that opened the block in the prompt: the raw text is
    // thinking without an open tag, and there is no answer.
    e.completion.mockResolvedValue({
      text: 'still weighing what matters',
      content: '',
    });
    const summarize = createEngineSummarizer(e as any);
    expect(await summarize({transcript: 'User: hi', previousSummary: ''})).toBe(
      '',
    );
  });

  it('does not run once the send was stopped', async () => {
    const e = engine();
    const controller = new AbortController();
    controller.abort();
    const summarize = createEngineSummarizer(e as any, {
      signal: controller.signal,
    });
    await expect(
      summarize({transcript: 'User: hi', previousSummary: ''}),
    ).rejects.toThrow();
    expect(e.completion).not.toHaveBeenCalled();
  });

  it('stops the engine when the send is stopped mid-summary', async () => {
    const controller = new AbortController();
    const e = engine();
    e.completion.mockImplementation(async () => {
      controller.abort();
      return {text: 'partial', content: 'partial'};
    });
    const summarize = createEngineSummarizer(e as any, {
      signal: controller.signal,
    });
    await expect(
      summarize({transcript: 'User: hi', previousSummary: ''}),
    ).rejects.toThrow();
    expect(e.stopCompletion).toHaveBeenCalled();
  });
});

describe('summary text', () => {
  it('writes one transcript line per message', () => {
    expect(transcriptLine({role: 'user', content: 'Hi'})).toBe('User: Hi');
    expect(
      transcriptLine({role: 'assistant', content: '<think>a</think>Yes'}),
    ).toBe('Assistant: Yes');
    expect(
      transcriptLine({
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            type: 'function',
            id: 'c',
            function: {name: 'search', arguments: '{}'},
          },
        ],
      }),
    ).toBe('Assistant: [called search]');
    expect(transcriptLine({role: 'assistant', content: '  '})).toBe('');
  });

  it('keeps the newest lines that fit the budget', () => {
    expect(fitTranscript(['a', 'b', 'c'], [5, 5, 5], 10)).toBe('b\nc');
    expect(fitTranscript(['a'], [50], 10)).toBe('');
  });

  it('cleans the model reply', () => {
    expect(cleanSummary(undefined)).toBe('');
    expect(
      cleanSummary('<think>plan</think> Summary: The user likes tea.'),
    ).toBe('The user likes tea.');
    expect(cleanSummary(`${SUMMARY_HEADING}\nFacts.`)).toBe('Facts.');
  });
});
