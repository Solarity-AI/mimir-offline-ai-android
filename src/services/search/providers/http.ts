/**
 * Body-size cap stops a hostile/oversized response from buffering into JS memory
 * and OOMing a device holding a multi-GB model. Calls throw — never silent-empty.
 */

const DEFAULT_TIMEOUT_MS = 12000;

const MAX_BODY_BYTES = 2 * 1024 * 1024;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const asString = (value: unknown): string =>
  typeof value === 'string' ? value : '';

export const asStringArray = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];

export const requireKey = (key: string, providerLabel: string): string => {
  if (!key || key.trim().length === 0) {
    throw new Error(`${providerLabel} key not set`);
  }
  return key.trim();
};

const withTimeout = async <T>(
  input: string,
  init: RequestInit,
  timeoutMs: number,
  consume: (res: Response) => Promise<T>,
): Promise<T> => {
  const callerSignal = init.signal;
  if (callerSignal?.aborted) {
    throw new Error('cancelled');
  }
  const controller = new AbortController();
  let firedBy: 'caller' | 'timer' | undefined;
  let rejectOnAbort: ((err: Error) => void) | undefined;
  const abortRace = new Promise<never>((_resolve, reject) => {
    rejectOnAbort = reject;
  });
  abortRace.catch(() => {});
  const fire = (source: 'caller' | 'timer') => {
    if (firedBy !== undefined) {
      return;
    }
    firedBy = source;
    controller.abort();
    rejectOnAbort?.(new Error(source === 'caller' ? 'cancelled' : 'timed out'));
  };
  const onCallerAbort = () => fire('caller');
  const timer = setTimeout(() => fire('timer'), timeoutMs);
  callerSignal?.addEventListener('abort', onCallerAbort);
  try {
    const fetchPromise = fetch(input, {
      ...init,
      credentials: 'omit',
      signal: controller.signal,
    });
    fetchPromise.catch(() => {});
    const res = await Promise.race([fetchPromise, abortRace]);
    if (firedBy === 'caller') {
      throw new Error('cancelled');
    }
    if (firedBy === 'timer') {
      throw new Error('timed out');
    }
    const consumePromise = consume(res);
    consumePromise.catch(() => {});
    return await Promise.race([consumePromise, abortRace]);
  } catch (e) {
    if (firedBy === 'caller') {
      throw new Error('cancelled');
    }
    if (firedBy === 'timer') {
      throw new Error('timed out');
    }
    throw e;
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
};

const assertWithinDeclaredSize = (res: Response): void => {
  const declared = res.headers?.get?.('content-length');
  if (declared) {
    const bytes = Number(declared);
    if (Number.isFinite(bytes) && bytes > MAX_BODY_BYTES) {
      throw new Error('response too large');
    }
  }
};

const DEFAULT_RETRY_WAIT_MS = 1000;

const MAX_RETRY_WAIT_MS = 2000;

const parseSecondsMs = (value: string): number | null =>
  /^\d+(\.\d+)?$/.test(value.trim()) ? Number(value) * 1000 : null;

export const retryAfterMs = (value: string): number | null => {
  const seconds = parseSecondsMs(value);
  if (seconds !== null) {
    return seconds;
  }
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : date - Date.now();
};

const rateLimitResetMs = (value: string): number | null => {
  const waits = value
    .split(',')
    .map(parseSecondsMs)
    .filter((ms): ms is number => ms !== null);
  return waits.length > 0 ? Math.min(...waits) : null;
};

/** The wait before retrying a 429, or null when the server asks for longer. */
const rateLimitRetryWaitMs = (res: Response): number | null => {
  const retryAfter = res.headers?.get?.('retry-after');
  const xReset = res.headers?.get?.('x-ratelimit-reset');
  const reset = res.headers?.get?.('ratelimit-reset');
  const hint =
    (retryAfter != null ? retryAfterMs(retryAfter) : null) ??
    (xReset != null ? rateLimitResetMs(xReset) : null) ??
    (reset != null ? rateLimitResetMs(reset) : null);
  if (hint === null || hint < 0) {
    return DEFAULT_RETRY_WAIT_MS;
  }
  return hint <= MAX_RETRY_WAIT_MS ? hint : null;
};

export const waitOrCancel = (ms: number, signal?: AbortSignal | null) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('cancelled'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('cancelled'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort);
  });

const readJsonBody = async <T>(res: Response): Promise<T> => {
  if (!res.ok) {
    throw new Error(`request failed (${res.status})`);
  }
  assertWithinDeclaredSize(res);
  // RN fetch can't stream-cap; bound the text before JSON.parse so an unsized
  // over-cap body isn't parsed into an even larger object.
  const text = await res.text();
  if (text.length > MAX_BODY_BYTES) {
    throw new Error('response too large');
  }
  return JSON.parse(text) as T;
};

export const fetchJson = async <T>(
  input: string,
  init: RequestInit,
  {
    timeoutMs = DEFAULT_TIMEOUT_MS,
    retryOn429 = false,
  }: {timeoutMs?: number; retryOn429?: boolean} = {},
): Promise<T> => {
  type AttemptResult = {retryWaitMs: number} | {value: T};
  const first = await withTimeout<AttemptResult>(
    input,
    init,
    timeoutMs,
    async res => {
      const retryWaitMs =
        retryOn429 && res.status === 429 ? rateLimitRetryWaitMs(res) : null;
      if (retryWaitMs !== null) {
        return {retryWaitMs};
      }
      return {value: await readJsonBody<T>(res)};
    },
  );
  if ('retryWaitMs' in first) {
    await waitOrCancel(first.retryWaitMs, init.signal);
    return withTimeout<T>(input, init, timeoutMs, readJsonBody);
  }
  return first.value;
};

export const fetchText = async (
  input: string,
  init: RequestInit,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<string> =>
  withTimeout(input, init, timeoutMs, async res => {
    if (!res.ok) {
      throw new Error(`request failed (${res.status})`);
    }
    assertWithinDeclaredSize(res);
    // RN fetch is XHR-backed (no streaming reader), so the full body is
    // materialized here before this slice — the clamp caps output, not peak memory.
    const text = await res.text();
    return text.length > MAX_BODY_BYTES ? text.slice(0, MAX_BODY_BYTES) : text;
  });
