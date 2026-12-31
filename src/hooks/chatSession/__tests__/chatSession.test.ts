import {AppState} from 'react-native';

import type {CompletionResult} from '../../../utils/completionTypes';
import type {MessageType} from '../../../utils/types';
import {savedRetryRows} from '../send';
import {cutDuringThinking, unlessAborted} from '../stop';
import {yieldToTouches} from '../stream';

const USER = 'user';

const question = (id: string, text: string, metadata = {}) =>
  ({
    id,
    type: 'text',
    text,
    author: {id: USER},
    createdAt: 1,
    metadata,
  }) as MessageType.Text;

const cutAnswer = (id: string) =>
  ({
    id,
    type: 'assistant_turn',
    author: {id: 'assistant'},
    createdAt: 2,
    steps: [],
    metadata: {interrupted: true},
  }) as MessageType.AssistantTurn;

describe('send: savedRetryRows', () => {
  it('replaces a question that never got an answer', () => {
    expect(savedRetryRows([question('q', 'Hi')], USER, 'Hi')).toEqual(['q']);
  });

  it('replaces a cut answer together with its question', () => {
    const rows = [cutAnswer('a'), question('q', 'Hi')];
    expect(savedRetryRows(rows, USER, 'Hi')).toEqual(['a', 'q']);
  });

  it('keeps the rows of another, stopped or damaged question', () => {
    expect(savedRetryRows([], USER, 'Hi')).toEqual([]);
    expect(savedRetryRows([question('q', 'Bye')], USER, 'Hi')).toEqual([]);
    expect(savedRetryRows([question('q', 'Hi')], USER, 'Hi', 'q')).toEqual([]);
    expect(
      savedRetryRows([question('q', 'Hi', {damaged: true})], USER, 'Hi'),
    ).toEqual([]);
  });
});

describe('stop: unlessAborted', () => {
  it('passes on the result and the error of the work', async () => {
    const {signal} = new AbortController();
    await expect(unlessAborted(Promise.resolve(1), signal)).resolves.toBe(1);
    await expect(
      unlessAborted(Promise.reject(new Error('broken')), signal),
    ).rejects.toThrow('broken');
  });

  it('ends at once when the run is stopped, before or during the work', async () => {
    const never = new Promise<number>(() => {});
    const during = new AbortController();
    const waiting = unlessAborted(never, during.signal);
    during.abort();
    await expect(waiting).resolves.toBeUndefined();
    await expect(unlessAborted(never, during.signal)).resolves.toBeUndefined();
  });
});

describe('stop: cutDuringThinking', () => {
  const result = (fields: Partial<CompletionResult>) =>
    fields as CompletionResult;

  it('is true only when a limit ended a reply that had only thinking', () => {
    const thinking = {reasoning_content: 'hm', content: ''};
    expect(cutDuringThinking(result({...thinking, stopped_limit: 1}))).toBe(
      true,
    );
    expect(cutDuringThinking(result({...thinking, truncated: true}))).toBe(
      true,
    );
    expect(cutDuringThinking(result(thinking))).toBeFalsy();
    expect(
      cutDuringThinking(
        result({...thinking, content: 'Yes', stopped_limit: 1}),
      ),
    ).toBe(false);
  });
});

describe('stream: yieldToTouches', () => {
  const setState = (state: typeof AppState.currentState) =>
    Object.defineProperty(AppState, 'currentState', {
      value: state,
      configurable: true,
      writable: true,
    });
  const before = AppState.currentState;

  beforeEach(() => {
    jest.useFakeTimers();
    setState('active');
  });

  afterEach(() => {
    jest.useRealTimers();
    setState(before);
  });

  it('gives touches one timer turn', async () => {
    const done = jest.fn();
    const waiting = yieldToTouches(new AbortController().signal).then(done);
    await Promise.resolve();
    expect(done).not.toHaveBeenCalled();
    jest.runAllTimers();
    await waiting;
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('needs no timer after a stop or in the background', async () => {
    const run = new AbortController();
    const waiting = yieldToTouches(run.signal);
    run.abort();
    await waiting;
    await yieldToTouches(run.signal);
    setState('background');
    await yieldToTouches(new AbortController().signal);
    expect(jest.getTimerCount()).toBe(0);
  });
});
