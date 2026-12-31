import {stopQuietly} from '../utils/stopQuietly';

/** How long a started reply may go without a new token. */
export const STALL_LIMIT_MS = 60_000;
/** How long a stopped engine gets to end the call itself. */
export const STALL_STOP_GRACE_MS = 5_000;
const TICK_MS = 5_000;

/** The engine began a reply and then produced no token for STALL_LIMIT_MS. */
export class GenerationStalledError extends Error {
  constructor() {
    super('The model stopped responding. Load it again if this repeats.');
    this.name = 'GenerationStalledError';
  }
}

/**
 * Ends a streamed completion whose tokens dry up. Counting starts at the first
 * token: a long prompt is silent for minutes on a slow phone and is not stuck.
 *
 * Time is counted in ticks, not read from a clock, so a phone that froze the
 * app in the background adds 1 tick at most when the app returns.
 *
 * On a stall the engine is asked to stop first. The caller may start the next
 * completion once this one settles, so it settles with the native call, or
 * after STALL_STOP_GRACE_MS when that call never returns. `onToken` answers
 * false from then on: a token that still arrives belongs to a failed reply.
 */
export function endWhenStalled<T>(
  start: (onToken: () => boolean) => Promise<T>,
  stop: () => unknown,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let silentMs = 0;
    let stalled = false;
    let settled = false;

    const settle = (finish: () => void) => {
      settled = true;
      clearTimeout(timer);
      finish();
    };
    const fail = () => settle(() => reject(new GenerationStalledError()));
    const tick = () => {
      silentMs += TICK_MS;
      if (silentMs < STALL_LIMIT_MS) {
        timer = setTimeout(tick, TICK_MS);
        return;
      }
      stalled = true;
      timer = setTimeout(fail, STALL_STOP_GRACE_MS);
      stopQuietly(stop);
    };
    const onToken = () => {
      silentMs = 0;
      if (timer === undefined && !settled) {
        timer = setTimeout(tick, TICK_MS);
      }
      return !(stalled && settled);
    };

    start(onToken).then(
      result => (stalled ? fail() : settle(() => resolve(result))),
      error => (stalled ? fail() : settle(() => reject(error))),
    );
  });
}
