import type {GenerationLease} from '../../../store/generationLease';
import type {CompletionEngine} from '../../../utils/completionTypes';
import {afterAnswer, cancelIdleChat} from '../idleChat';

const makeLease = (engine: CompletionEngine) => {
  const controller = new AbortController();
  const end = jest.fn();
  const lease: GenerationLease = {
    engine,
    signal: controller.signal,
    abort: () => controller.abort(),
    end,
  };
  return {lease, end};
};

describe('idleChat', () => {
  const engine = {} as CompletionEngine;

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    cancelIdleChat();
    jest.useRealTimers();
  });

  it('aborts an active idle lease when a replacement afterAnswer is scheduled', async () => {
    const first = makeLease(engine);
    let releaseFirst!: () => void;

    afterAnswer(
      engine,
      () => first.lease,
      () =>
        new Promise<void>(resolve => {
          releaseFirst = resolve;
        }),
    );
    await jest.advanceTimersByTimeAsync(0);
    expect(first.lease.signal.aborted).toBe(false);

    afterAnswer(engine, () => null, jest.fn());
    expect(first.lease.signal.aborted).toBe(true);

    releaseFirst();
    await Promise.resolve();
    expect(first.end).toHaveBeenCalledTimes(1);
  });

  it('does not let a finishing earlier task clear a newer running lease handle', async () => {
    const first = makeLease(engine);
    const second = makeLease(engine);
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;

    afterAnswer(
      engine,
      () => first.lease,
      () =>
        new Promise<void>(resolve => {
          releaseFirst = resolve;
        }),
    );
    await jest.advanceTimersByTimeAsync(0);

    // Schedule a second task that acquires its own lease while the first is still unwinding.
    afterAnswer(
      engine,
      () => second.lease,
      () =>
        new Promise<void>(resolve => {
          releaseSecond = resolve;
        }),
    );
    await jest.advanceTimersByTimeAsync(0);
    expect(second.lease.signal.aborted).toBe(false);

    // First task finishes its cleanup while second is running.
    releaseFirst();
    await Promise.resolve();
    await Promise.resolve();

    // cancelIdleChat must still abort the active second lease.
    cancelIdleChat();
    expect(second.lease.signal.aborted).toBe(true);

    releaseSecond();
    await Promise.resolve();
    expect(second.end).toHaveBeenCalledTimes(1);
  });
});
