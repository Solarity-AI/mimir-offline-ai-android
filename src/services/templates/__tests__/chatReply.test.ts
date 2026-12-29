import {EMPTY_REPLY, readChatReply, replyStops} from '../chatReply';
import {localChatEngine} from '../localChat';
import type {
  CompletionEngine,
  CompletionStreamData,
} from '../../../utils/completionTypes';

// Recorded Android 17 boundary from DeepSeek-R1-Distill-Qwen-1.5B-Q8_0, seed 42,
// context 2048, “What is the capital of France?” The embedded template
// supplied the opening tag. Only the end of the reasoning is retained.
const recorded =
  'answer should be Paris.\n</think>\n\nThe capital of France is Paris.';

describe('readChatReply', () => {
  it('recovers a recorded close-only reply when native content is empty', () => {
    expect(readChatReply({text: recorded, content: ''})).toEqual({
      reasoning: 'answer should be Paris.',
      content: 'The capital of France is Paris.',
    });
  });

  it.each(['think', 'thinking', 'thought', 'analysis'])(
    'handles %s tags',
    tag => {
      expect(readChatReply({content: `<${tag}>check</${tag}> Done.`})).toEqual({
        reasoning: 'check',
        content: 'Done.',
      });
    },
  );

  it('keeps a native answer separate and displays no duplicate reasoning', () => {
    expect(
      readChatReply({
        text: recorded,
        reasoningContent: 'native',
        content: 'Paris.',
      }),
    ).toEqual({
      reasoning: 'native',
      content: 'Paris.',
    });
  });

  it('holds split opening tags, and gives a next step only at the end', () => {
    expect(readChatReply({text: '<thi', partial: true}).content).toBe('');
    expect(readChatReply({text: '<think>not finished', partial: true})).toEqual(
      {
        reasoning: 'not finished',
        content: '',
      },
    );
    expect(readChatReply({text: '<think>not finished'})).toEqual({
      reasoning: 'not finished',
      content: EMPTY_REPLY,
    });
    expect(
      readChatReply({reasoningContent: 'check', text: 'check'}).content,
    ).toBe(EMPTY_REPLY);
    expect(readChatReply({content: '   '}).content).toBe(EMPTY_REPLY);
  });

  it('leaves literal markers in an otherwise ordinary answer', () => {
    const content = 'Here is an example: <think>text</think>.';
    expect(readChatReply({content})).toEqual({content, reasoning: ''});
  });

  it('holds split custom opening tags while streaming and recovers custom close-only replies', () => {
    const customTags = {open: '<|thought|>', close: '<|/thought|>'};
    expect(
      readChatReply({text: '<|tho', partial: true, tags: customTags}).content,
    ).toBe('');
    expect(
      readChatReply({
        text: 'plan first<|/thought|>\nParis.',
        tags: customTags,
      }),
    ).toEqual({
      reasoning: 'plan first',
      content: 'Paris.',
    });
  });

  it('keeps already-separated native answers when forcedOpen and template tags are passed', () => {
    const thinkTags = {open: '<think>', close: '</think>'};
    expect(
      readChatReply({
        text: 'plan</think>Paris.',
        reasoningContent: 'plan',
        content: 'Paris.',
        tags: thinkTags,
        forcedOpen: true,
      }),
    ).toEqual({
      reasoning: 'plan',
      content: 'Paris.',
    });
    expect(
      readChatReply({
        text: '</think>Paris.',
        reasoningContent: '',
        content: 'Paris.',
        tags: thinkTags,
        forcedOpen: true,
      }),
    ).toEqual({
      reasoning: '',
      content: 'Paris.',
    });
  });

  it('holds split closing tags while streaming and flushes them only at the end', () => {
    const thinkTags = {open: '<think>', close: '</think>'};
    const customTags = {open: '<|thought|>', close: '<|/thought|>'};
    expect(readChatReply({text: '<think>plan</thi', partial: true})).toEqual({
      reasoning: 'plan',
      content: '',
    });
    expect(
      readChatReply({
        text: 'plan</thi',
        partial: true,
        tags: thinkTags,
        forcedOpen: true,
      }),
    ).toEqual({
      reasoning: 'plan',
      content: '',
    });
    expect(
      readChatReply({
        text: '<|thought|>plan<|/tho',
        partial: true,
        tags: customTags,
      }),
    ).toEqual({
      reasoning: 'plan',
      content: '',
    });
    expect(readChatReply({text: '<think>plan</thi'})).toEqual({
      reasoning: 'plan</thi',
      content: EMPTY_REPLY,
    });
  });

  it('keeps end-of-turn markers while removing thinking boundaries', () => {
    expect(
      replyStops(
        ['</think>', '<custom>', '</custom>', '<end_of_turn>'],
        '<custom>',
        '</custom>',
      ),
    ).toEqual(['<end_of_turn>']);
  });
});

describe('local chat budget', () => {
  const request = {n_predict: 64, thinking_budget_tokens: 1024};
  const engine = (
    emit: (callback: (data: CompletionStreamData) => void) => void,
  ) =>
    ({
      completion: jest.fn(async (_params, callback) => {
        if (callback) {
          emit(callback);
        }
        return {text: recorded, content: ''};
      }),
      stopCompletion: jest.fn(async () => {}),
    }) satisfies CompletionEngine;

  it('reserves an answer before a near-full window reaches the normal thinking minimum', async () => {
    const native = engine(() => {});
    const chat = localChatEngine(native, {
      signal: new AbortController().signal,
      mayThink: true,
      room: 120,
    });
    const onData = jest.fn();
    const result = await chat.completion(request, onData);
    expect(native.completion.mock.calls[0][0].thinking_budget_tokens).toBe(0);
    expect(result.content).toBe('The capital of France is Paris.');
    expect(onData).toHaveBeenCalledWith(
      expect.objectContaining({content: result.content}),
    );
    expect(request.thinking_budget_tokens).toBe(1024);
  });

  it('keeps an ordinary model’s native answer limit', async () => {
    const native = engine(() => {});
    await localChatEngine(native, {
      signal: new AbortController().signal,
      mayThink: false,
      room: 2048,
    }).completion(request, jest.fn());
    expect(native.completion.mock.calls[0][0].n_predict).toBe(64);
  });

  it('splits LFM3 replies cleanly when template thinking_end_tag carries a leading newline', async () => {
    const native = {
      completion: jest.fn(async (_params, callback) => {
        const text = 'plan tides</think>Tides are driven by gravity.';
        callback?.({accumulated_text: text, content: ''});
        return {text, content: ''};
      }),
      stopCompletion: jest.fn(async () => {}),
    } satisfies CompletionEngine;

    const result = await localChatEngine(native, {
      signal: new AbortController().signal,
      mayThink: true,
      room: 4096,
      template: {
        type: 'jinja',
        prompt: '<|im_start|>assistant\n<think>',
        has_media: false,
        thinking_forced_open: true,
        thinking_start_tag: '<think>',
        thinking_end_tag: '\n</think>',
      },
    }).completion({n_predict: -1, thinking_budget_tokens: 1024}, jest.fn());

    expect(result.reasoning_content).toBe('plan tides');
    expect(result.content).toBe('Tides are driven by gravity.');
  });

  it('holds partial closing tags while streaming and preserves a final answer that starts like a tag', async () => {
    const streamed: CompletionStreamData[] = [];
    const thinkingNative = {
      completion: jest.fn(async (_params, callback) => {
        callback?.({accumulated_text: 'plan', content: ''});
        callback?.({accumulated_text: 'plan</thi', content: ''});
        callback?.({accumulated_text: 'plan</think>Paris.', content: ''});
        return {text: 'plan</think>Paris.', content: ''};
      }),
      stopCompletion: jest.fn(async () => {}),
    } satisfies CompletionEngine;

    const thinkingResult = await localChatEngine(thinkingNative, {
      signal: new AbortController().signal,
      mayThink: true,
      room: 4096,
      template: {
        type: 'jinja',
        prompt: '<think>',
        has_media: false,
        thinking_forced_open: true,
        thinking_start_tag: '<think>',
        thinking_end_tag: '</think>',
      },
    }).completion({n_predict: -1, thinking_budget_tokens: 1024}, data =>
      streamed.push(data),
    );

    expect(streamed.map(d => d.reasoning_content)).toEqual(['plan', 'plan']);
    expect(thinkingResult.reasoning_content).toBe('plan');
    expect(thinkingResult.content).toBe('Paris.');

    const shortNative = {
      completion: jest.fn(async (_params, callback) => {
        callback?.({accumulated_text: '<', content: '<'});
        return {text: '<', content: '<'};
      }),
      stopCompletion: jest.fn(async () => {}),
    } satisfies CompletionEngine;

    const shortResult = await localChatEngine(shortNative, {
      signal: new AbortController().signal,
      mayThink: false,
      room: 4096,
    }).completion({n_predict: 16}, jest.fn());

    expect(shortResult.content).toBe('<');

    const thinkingOnlyNative = {
      completion: jest.fn(async (_params, callback) => {
        callback?.({accumulated_text: '<think>check x <', content: ''});
        return {text: '<think>check x <', content: ''};
      }),
      stopCompletion: jest.fn(async () => {}),
    } satisfies CompletionEngine;

    const thinkingOnlyResult = await localChatEngine(thinkingOnlyNative, {
      signal: new AbortController().signal,
      mayThink: true,
      room: 4096,
    }).completion({n_predict: -1, thinking_budget_tokens: 1024}, jest.fn());

    expect(thinkingOnlyResult.reasoning_content).toBe('check x <');
    expect(thinkingOnlyResult.content).toBe('');
  });

  it('never restores late tokens after a manual stop', async () => {
    const controller = new AbortController();
    const native = engine(callback => {
      controller.abort();
      callback({content: 'late'});
    });
    const onData = jest.fn();
    await localChatEngine(native, {
      signal: controller.signal,
      mayThink: true,
      room: 2048,
    }).completion(request, onData);
    expect(onData).not.toHaveBeenCalled();
  });
});
