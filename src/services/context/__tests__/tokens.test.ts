import {
  IMAGE_TOKEN_ESTIMATE,
  MESSAGE_OVERHEAD_TOKENS,
  createTokenCounter,
  estimateTokens,
} from '../tokens';

describe('estimateTokens', () => {
  it('counts about 3 ASCII characters per token', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('abc')).toBe(1);
    expect(estimateTokens('abcd')).toBe(2);
  });

  it('counts every other character as a token', () => {
    expect(estimateTokens('日本語')).toBe(3);
    expect(estimateTokens('héllo')).toBe(3); // 4 ASCII -> 2, plus 1
  });
});

describe('createTokenCounter', () => {
  it('counts with the model tokenizer and caches by text', async () => {
    const tokenize = jest.fn(async (text: string) => ({
      tokens: text.split(' '),
    }));
    const counter = createTokenCounter(tokenize);
    expect(await counter.countText('one two three')).toBe(3);
    expect(await counter.countText('one two three')).toBe(3);
    expect(tokenize).toHaveBeenCalledTimes(1);
  });

  it('falls back to the estimate when the tokenizer throws', async () => {
    const counter = createTokenCounter(async () => {
      throw new Error('context released');
    });
    expect(await counter.countText('abcdef')).toBe(2);
  });

  it('adds the message frame, tool calls and images, not past reasoning', async () => {
    const counter = createTokenCounter();
    expect(
      await counter.countMessage({
        role: 'assistant',
        content: 'abc',
        reasoning_content: 'a very long chain of thought',
      }),
    ).toBe(MESSAGE_OVERHEAD_TOKENS + 1);
    expect(
      await counter.countMessage({
        role: 'user',
        content: [
          {type: 'text', text: 'abc'},
          {type: 'image_url', image_url: {url: 'file://a.jpg'}},
        ],
      }),
    ).toBe(MESSAGE_OVERHEAD_TOKENS + 1 + IMAGE_TOKEN_ESTIMATE);
    const withCall = await counter.countMessage({
      role: 'assistant',
      content: '',
      tool_calls: [
        {
          type: 'function',
          id: 'c1',
          function: {name: 'search', arguments: '{"q":"x"}'},
        },
      ],
    });
    expect(withCall).toBeGreaterThan(MESSAGE_OVERHEAD_TOKENS + 5);
  });
});

describe('tokenizer recovery', () => {
  it('uses the model count on the next send after a temporary error', async () => {
    const tokenize = jest
      .fn(async () => ({tokens: [1, 2, 3, 4]}))
      .mockRejectedValueOnce(new Error('tokenizer busy'));
    const counter = createTokenCounter(tokenize);
    const text = 'abcdef';
    expect(await counter.countText(text)).toBe(estimateTokens(text));
    expect(await counter.countText(text)).toBe(4);
    expect(await counter.countText(text)).toBe(4);
    expect(tokenize).toHaveBeenCalledTimes(2);
  });

  it('keeps the successful count if an earlier read fails later', async () => {
    let fail!: (error: Error) => void;
    const slow = new Promise<{tokens: number[]}>((_, reject) => {
      fail = reject;
    });
    const tokenize = jest
      .fn(async () => ({tokens: [1, 2, 3]}))
      .mockReturnValueOnce(slow);
    const counter = createTokenCounter(tokenize);
    const earlier = counter.countText('hello world');
    expect(await counter.countText('hello world')).toBe(3);
    fail(new Error('unavailable'));
    await earlier;
    expect(await counter.countText('hello world')).toBe(3);
    expect(tokenize).toHaveBeenCalledTimes(2);
  });

  it('retries a malformed count and still charges for both images', async () => {
    const tokenize = jest
      .fn(async () => ({tokens: [1]}))
      .mockResolvedValueOnce({} as {tokens: number[]});
    const counter = createTokenCounter(tokenize);
    const text = 'hello 🌞';
    const read = () =>
      counter.countMessage({
        role: 'user',
        content: [
          {type: 'image_url', image_url: {url: 'file://a.jpg'}},
          {type: 'text', text},
          {type: 'image_url', image_url: {url: 'file://b.jpg'}},
        ],
      });
    const fixed = MESSAGE_OVERHEAD_TOKENS + 2 * IMAGE_TOKEN_ESTIMATE;
    expect(await read()).toBe(fixed + estimateTokens(text));
    expect(await read()).toBe(fixed + 1);
  });
});
