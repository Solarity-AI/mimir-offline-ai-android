import {
  ReasoningStreamSplitter,
  isThinkingForcedOpen,
  splitReasoning,
} from '../reasoningSplit';

import {loadTemplateFixtures} from './fixtures';

const THINK = {open: '<think>', close: '</think>'};
const fixtures = loadTemplateFixtures();

const runStream = (
  tokens: string[],
  tags: typeof THINK | null,
  forcedOpen: boolean,
) => {
  const splitter = new ReasoningStreamSplitter(tags, {forcedOpen});
  const streamed = {reasoning: '', content: ''};
  for (const token of [...tokens, null]) {
    const delta = token === null ? splitter.flush() : splitter.feed(token);
    streamed.reasoning += delta.reasoning;
    streamed.content += delta.content;
  }
  return {splitter, streamed};
};

describe('reasoning split on recorded streams', () => {
  it.each(fixtures.map(fixture => [fixture.family, fixture]))(
    '%s separates the answer from the thinking',
    (_family, fixture) => {
      const forcedOpen = isThinkingForcedOpen(
        fixture.expectedPrompt,
        fixture.reasoning,
      );
      const {splitter, streamed} = runStream(
        fixture.stream.tokens,
        fixture.reasoning,
        forcedOpen,
      );
      expect(splitter.reasoning).toBe(fixture.stream.expectedReasoning);
      expect(splitter.content).toBe(fixture.stream.expectedContent);
      // The deltas add up to the same split, so a live view stays in step.
      expect(streamed.reasoning.trim()).toBe(fixture.stream.expectedReasoning);
      expect(streamed.content.trim()).toBe(fixture.stream.expectedContent);
      expect(splitter.content).not.toContain('<think>');
      expect(splitter.content).not.toContain('</think>');
    },
  );

  it.each(fixtures.map(fixture => [fixture.family, fixture]))(
    '%s splits the same when every character is its own token',
    (_family, fixture) => {
      const forcedOpen = isThinkingForcedOpen(
        fixture.expectedPrompt,
        fixture.reasoning,
      );
      const chars = fixture.stream.tokens.join('').split('');
      const {splitter} = runStream(chars, fixture.reasoning, forcedOpen);
      expect(splitter.reasoning).toBe(fixture.stream.expectedReasoning);
      expect(splitter.content).toBe(fixture.stream.expectedContent);
    },
  );
});

describe('ReasoningStreamSplitter', () => {
  it('treats a reply without an open tag as all answer', () => {
    expect(splitReasoning('Rome.', THINK)).toEqual({
      reasoning: '',
      content: 'Rome.',
    });
  });

  it('holds back a partial open tag until it is complete', () => {
    const splitter = new ReasoningStreamSplitter(THINK);
    expect(splitter.feed('<th')).toEqual({reasoning: '', content: ''});
    expect(splitter.feed('ink>plan')).toEqual({reasoning: 'plan', content: ''});
    expect(splitter.isThinking).toBe(true);
  });

  it('releases a held partial tag as text at the end of the stream', () => {
    expect(splitReasoning('<th', THINK)).toEqual({
      reasoning: '',
      content: '<th',
    });
    expect(splitReasoning('<think>half </thi', THINK)).toEqual({
      reasoning: 'half </thi',
      content: '',
    });
  });

  it('keeps later tags in the answer as text', () => {
    expect(
      splitReasoning('<think>a</think>Use <think> tags like this.', THINK),
    ).toEqual({reasoning: 'a', content: 'Use <think> tags like this.'});
  });

  it('counts only tokens inside the thinking block', () => {
    const splitter = new ReasoningStreamSplitter(THINK);
    for (const token of ['<think>', 'a', 'b', '</think>', 'answer']) {
      splitter.feed(token);
    }
    expect(splitter.thinkingTokens).toBe(3);
    expect(splitter.isThinking).toBe(false);
  });

  it('passes everything through as answer for a family without tags', () => {
    expect(splitReasoning('<think>x</think>y', null)).toEqual({
      reasoning: '',
      content: '<think>x</think>y',
    });
  });
});

describe('isThinkingForcedOpen', () => {
  it('is true only when the prompt ends inside an open block', () => {
    expect(isThinkingForcedOpen('assistant\n<think>\n', THINK)).toBe(true);
    expect(
      isThinkingForcedOpen('assistant\n<think>\n\n</think>\n\n', THINK),
    ).toBe(false);
    expect(isThinkingForcedOpen('assistant\n', THINK)).toBe(false);
    expect(isThinkingForcedOpen('assistant\n<think>\n', null)).toBe(false);
  });
});
