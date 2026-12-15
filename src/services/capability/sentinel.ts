import type {Quarantine} from './quarantine';
import {BACKEND_ORDER, BackendId} from './types';

// Load sentinel: a small file written before every Android model-load attempt
// and removed once the load is known to be safe (first token, a clean load
// failure, or an unload). A native crash kills the process with it still on
// disk, so the next app start finds it, adds a quarantine entry for that
// backend, model and device build, and the next load goes down the ladder
// instead of crashing again. On Android 11+ the process exit history
// (ApplicationExitInfo) says how the last process died.

/** The sentinel path under the app's files dir (`files/engine/load.sentinel`). */
export const SENTINEL_DIR = 'engine';
export const SENTINEL_FILE = 'load.sentinel';

/**
 * - `loading`: `initLlama` was running. Any death here counts.
 * - `loaded`: the context loaded but has not produced a token yet. A death
 *   here only counts as a crash reason (or with no exit history at all), so an
 *   idle model that is swiped away or reclaimed in the background is not
 *   blamed.
 */
export type SentinelPhase = 'loading' | 'loaded';

export interface SentinelRecord {
  v: 1;
  /** The broker's quarantine key for the model (`modelQuarantineKey`). */
  modelSha256: string;
  backend: BackendId;
  nGpuLayers: number;
  ctx: number;
  appVersion: string;
  /** The broker's device-build fingerprint, so the entry matches next load. */
  fingerprint: string;
  phase: SentinelPhase;
  /** Epoch milliseconds when the attempt started. */
  at: number;
}

/** What the broker knows about one load attempt. */
export interface LoadAttempt {
  modelSha256: string;
  backend: BackendId;
  nGpuLayers: number;
  ctx: number;
  fingerprint: string;
}

/** Storage for the one sentinel file. `read` resolves null when absent. */
export interface SentinelFile {
  read(): Promise<string | null>;
  write(text: string): Promise<void>;
  remove(): Promise<void>;
}

/** One Android `ApplicationExitInfo` of the app's main process. */
export interface ExitRecord {
  /** `ApplicationExitInfo.REASON_*`. */
  reason: number;
  /** `RunningAppProcessInfo.IMPORTANCE_*` at death; 0 when unknown. */
  importance: number;
  /** Epoch milliseconds. */
  timestamp: number;
  status?: number;
  description?: string;
}

/** Newest first is not assumed. `null` when there is no exit history. */
export type ExitHistory = () => Promise<ExitRecord[] | null>;

/** `android.app.ApplicationExitInfo.REASON_*` (API 30+). */
export const EXIT_REASON = {
  UNKNOWN: 0,
  EXIT_SELF: 1,
  SIGNALED: 2,
  LOW_MEMORY: 3,
  CRASH: 4,
  CRASH_NATIVE: 5,
  ANR: 6,
  INITIALIZATION_FAILURE: 7,
  PERMISSION_CHANGE: 8,
  EXCESSIVE_RESOURCE_USAGE: 9,
  USER_REQUESTED: 10,
  USER_STOPPED: 11,
  DEPENDENCY_DIED: 12,
  OTHER: 13,
  FREEZER: 14,
  PACKAGE_STATE_CHANGE: 15,
  PACKAGE_UPDATED: 16,
} as const;

/** `RunningAppProcessInfo.IMPORTANCE_VISIBLE`: the user could see the app. */
export const IMPORTANCE_VISIBLE = 200;

/**
 * Why a leftover sentinel counts as a crashed load.
 *
 * - `native-crash`, `crash`, `low-memory`: the matching exit reason.
 * - `killed-mid-load`: another exit reason while `initLlama` was running.
 * - `sentinel-only`: no exit history (below Android 11, or no record).
 */
export type CrashCause =
  | 'native-crash'
  | 'crash'
  | 'low-memory'
  | 'killed-mid-load'
  | 'sentinel-only';

export type LeftoverVerdict =
  | {quarantine: true; cause: CrashCause; exit?: ExitRecord}
  | {
      quarantine: false;
      why: 'cpu' | 'app-updated' | 'exit-reason';
      exit?: ExitRecord;
    };

/** A crash found at start-up and the quarantine entry it added. */
export interface CrashRecovery {
  backend: BackendId;
  modelSha256: string;
  cause: CrashCause;
}

const CRASH_REASONS: Partial<Record<number, CrashCause>> = {
  [EXIT_REASON.CRASH_NATIVE]: 'native-crash',
  [EXIT_REASON.CRASH]: 'crash',
  [EXIT_REASON.LOW_MEMORY]: 'low-memory',
};

/** Parse a sentinel file; anything unreadable or wrong-shaped is null. */
export function parseSentinel(raw: string): SentinelRecord | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const s = value as SentinelRecord;
  const valid =
    typeof s === 'object' &&
    s !== null &&
    s.v === 1 &&
    typeof s.modelSha256 === 'string' &&
    BACKEND_ORDER.includes(s.backend) &&
    typeof s.nGpuLayers === 'number' &&
    typeof s.ctx === 'number' &&
    typeof s.appVersion === 'string' &&
    typeof s.fingerprint === 'string' &&
    (s.phase === 'loading' || s.phase === 'loaded') &&
    typeof s.at === 'number';
  return valid ? s : null;
}

/** The newest exit of the main process at or after the sentinel was written. */
export function exitAfter(
  history: ExitRecord[] | null,
  at: number,
): ExitRecord | undefined {
  return (history ?? [])
    .filter(record => record.timestamp >= at)
    .sort((a, b) => b.timestamp - a.timestamp)[0];
}

/**
 * Decide whether a sentinel left by the last process means its load crashed.
 * Pure: the start-up check feeds it the file and the exit history.
 */
export function classifyLeftover(
  sentinel: SentinelRecord,
  history: ExitRecord[] | null,
  appVersion: string,
): LeftoverVerdict {
  const exit = exitAfter(history, sentinel.at);
  if (sentinel.appVersion !== appVersion) {
    // An app update gets another try, as a new llama.rn build does.
    return {quarantine: false, why: 'app-updated', exit};
  }
  if (sentinel.backend === 'cpu') {
    // CPU is the last rung: there is nothing lower to switch to.
    return {quarantine: false, why: 'cpu', exit};
  }
  if (!exit) {
    return {quarantine: true, cause: 'sentinel-only'};
  }
  const crash = CRASH_REASONS[exit.reason];
  if (sentinel.phase === 'loading') {
    // The process died inside initLlama: whatever the reason, do not retry.
    return {quarantine: true, cause: crash ?? 'killed-mid-load', exit};
  }
  // Loaded, no token yet: only a crash, or running out of memory while the
  // user could see the app, is blamed on the backend.
  const backgroundReclaim =
    crash === 'low-memory' && exit.importance > IMPORTANCE_VISIBLE;
  if (crash && !backgroundReclaim) {
    return {quarantine: true, cause: crash, exit};
  }
  return {quarantine: false, why: 'exit-reason', exit};
}

export interface LoadSentinelOptions {
  platform: () => string;
  file: SentinelFile;
  exitHistory: ExitHistory;
  quarantine: Quarantine;
  appVersion: () => string;
  now: () => number;
}

/**
 * The sentinel's lifecycle. Android only: iOS has no backend ladder and no
 * exit history, so every method is a no-op there. No method ever throws; a
 * sentinel problem must never block a load.
 */
export class LoadSentinel {
  private readonly options: LoadSentinelOptions;
  private armed: SentinelRecord | null = null;
  private recovery: Promise<CrashRecovery | null> | null = null;
  /** File writes run one at a time, in call order. */
  private io: Promise<void> = Promise.resolve();

  constructor(options: LoadSentinelOptions) {
    this.options = options;
  }

  private get enabled() {
    return this.options.platform() === 'android';
  }

  private queue(label: string, op: () => Promise<void>): Promise<void> {
    this.io = this.io.then(op).catch(error => {
      console.warn(`[capability] load sentinel ${label} failed:`, error);
    });
    return this.io;
  }

  /**
   * Check once per process for a sentinel the last process left behind and
   * quarantine its backend when that load crashed. Every caller shares the
   * one result, so the load path can await it before reading the quarantine.
   */
  recover(): Promise<CrashRecovery | null> {
    if (!this.recovery) {
      this.recovery = this.runRecovery().catch(error => {
        console.warn('[capability] load crash check failed:', error);
        return null;
      });
    }
    return this.recovery;
  }

  private async runRecovery(): Promise<CrashRecovery | null> {
    if (!this.enabled) {
      return null;
    }
    const {file, exitHistory, quarantine, appVersion, now} = this.options;
    const raw = await file.read();
    if (raw === null) {
      return null;
    }
    await this.queue('clear', () => file.remove());
    const sentinel = parseSentinel(raw);
    if (!sentinel) {
      return null; // unreadable: dropped, nothing to blame
    }
    const history = await exitHistory().catch(error => {
      console.warn('[capability] exit history read failed:', error);
      return null;
    });
    const verdict = classifyLeftover(sentinel, history, appVersion());
    if (!verdict.quarantine) {
      console.log(
        `[capability] last load on ${sentinel.backend} did not crash it (${verdict.why})`,
      );
      return null;
    }
    await quarantine.record({
      fingerprint: sentinel.fingerprint,
      modelSha256: sentinel.modelSha256,
      backend: sentinel.backend,
      nGpuLayers: sentinel.nGpuLayers,
      reason: 'native-crash',
      at: now(),
    });
    console.warn(
      `[capability] last load crashed on ${sentinel.backend} (${verdict.cause}); quarantined`,
    );
    return {
      backend: sentinel.backend,
      modelSha256: sentinel.modelSha256,
      cause: verdict.cause,
    };
  }

  /** Write the sentinel before an `initLlama` attempt. */
  async arm(attempt: LoadAttempt): Promise<void> {
    if (!this.enabled) {
      return;
    }
    // Never overwrite the last process's sentinel before it is read.
    await this.recover();
    const record: SentinelRecord = {
      v: 1,
      ...attempt,
      appVersion: this.options.appVersion(),
      phase: 'loading',
      at: this.options.now(),
    };
    this.armed = record;
    await this.queue('write', () =>
      this.options.file.write(JSON.stringify(record)),
    );
  }

  /** `initLlama` returned: keep the sentinel until the first token. */
  async markLoaded(): Promise<void> {
    if (!this.armed || this.armed.phase === 'loaded') {
      return;
    }
    const record: SentinelRecord = {...this.armed, phase: 'loaded'};
    this.armed = record;
    await this.queue('write', () =>
      this.options.file.write(JSON.stringify(record)),
    );
  }

  /** The load is safe or over (first token, clean failure, unload). */
  async disarm(): Promise<void> {
    if (!this.armed) {
      return; // cheap: called on every first token
    }
    this.armed = null;
    await this.queue('clear', () => this.options.file.remove());
  }

  /** The sentinel this process has on disk now, if any (for tests and logs). */
  get current(): SentinelRecord | null {
    return this.armed;
  }
}
