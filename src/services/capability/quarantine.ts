import {
  BACKEND_ORDER,
  BackendId,
  QUARANTINE_REASONS,
  QuarantineEntry,
} from './types';

// Backends that failed to init for a model on this device build, kept in
// AsyncStorage as one small JSON list (the FeedbackStore pattern). An entry is
// skipped after `ttlMs` so a fixed driver or a moved model gets another try;
// the fingerprint changes on a system or llama.rn update, which also retries.

export const QUARANTINE_STORAGE_KEY = '@pocketpal_ai/capability_quarantine_v1';

/** 30 days. */
export const QUARANTINE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Oldest entries beyond this are dropped so the list stays small. */
export const QUARANTINE_MAX_ENTRIES = 50;

export interface KeyValueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export interface QuarantineOptions {
  storage: KeyValueStorage;
  now?: () => number;
  ttlMs?: number;
  maxEntries?: number;
}

const isEntry = (value: unknown): value is QuarantineEntry => {
  const e = value as QuarantineEntry;
  return (
    typeof e === 'object' &&
    e !== null &&
    typeof e.fingerprint === 'string' &&
    typeof e.modelSha256 === 'string' &&
    BACKEND_ORDER.includes(e.backend) &&
    typeof e.nGpuLayers === 'number' &&
    QUARANTINE_REASONS.includes(e.reason) &&
    typeof e.at === 'number'
  );
};

const sameSlot = (a: QuarantineEntry, b: QuarantineEntry) =>
  a.fingerprint === b.fingerprint &&
  a.modelSha256 === b.modelSha256 &&
  a.backend === b.backend;

export class Quarantine {
  private readonly storage: KeyValueStorage;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private entries: QuarantineEntry[] | null = null;
  private loadPromise: Promise<QuarantineEntry[]> | null = null;
  private writeChain: Promise<void> = Promise.resolve();
  private generation = 0;

  constructor(options: QuarantineOptions) {
    this.storage = options.storage;
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? QUARANTINE_TTL_MS;
    this.maxEntries = options.maxEntries ?? QUARANTINE_MAX_ENTRIES;
  }

  private isLive = (entry: QuarantineEntry) =>
    this.now() - entry.at < this.ttlMs;

  private async load(): Promise<QuarantineEntry[]> {
    if (this.entries === null) {
      if (!this.loadPromise) {
        const gen = this.generation;
        this.loadPromise = (async () => {
          let parsed: unknown = [];
          try {
            const raw = await this.storage.getItem(QUARANTINE_STORAGE_KEY);
            parsed = raw ? JSON.parse(raw) : [];
          } catch (error) {
            // A broken record must never block a load: start clean.
            console.warn('[capability] quarantine read failed:', error);
          }
          const loaded = Array.isArray(parsed) ? parsed.filter(isEntry) : [];
          if (this.generation === gen && this.entries === null) {
            this.entries = loaded;
          }
          return this.entries ?? loaded;
        })().finally(() => {
          this.loadPromise = null;
        });
      }
      await this.loadPromise;
    }
    this.entries = (this.entries ?? []).filter(this.isLive);
    return this.entries;
  }

  private enqueueWrite(op: () => Promise<void>): Promise<void> {
    this.writeChain = this.writeChain.then(op, op);
    return this.writeChain;
  }

  private async save(snapshot: QuarantineEntry[]): Promise<void> {
    await this.enqueueWrite(async () => {
      try {
        await this.storage.setItem(
          QUARANTINE_STORAGE_KEY,
          JSON.stringify(snapshot),
        );
      } catch (error) {
        // Kept in memory for this session even when the write fails.
        console.warn('[capability] quarantine write failed:', error);
      }
    });
  }

  /** Live entries, oldest first. */
  async list(): Promise<QuarantineEntry[]> {
    return [...(await this.load())];
  }

  /** Backends quarantined for this model on this device build. */
  async backendsFor(
    fingerprint: string,
    modelSha256: string,
  ): Promise<Set<BackendId>> {
    const entries = await this.load();
    return new Set(
      entries
        .filter(
          e => e.fingerprint === fingerprint && e.modelSha256 === modelSha256,
        )
        .map(e => e.backend),
    );
  }

  /** Add entries (one per backend slot; a newer one replaces the older). */
  async record(...added: QuarantineEntry[]): Promise<void> {
    if (added.length === 0) {
      return;
    }
    await this.load();
    const kept = (this.entries ?? [])
      .filter(this.isLive)
      .filter(e => !added.some(next => sameSlot(e, next)));
    const snapshot = [...kept, ...added].slice(-this.maxEntries);
    this.entries = snapshot;
    await this.save(snapshot);
  }

  async clear(): Promise<void> {
    this.generation++;
    this.loadPromise = null;
    this.entries = [];
    await this.enqueueWrite(async () => {
      try {
        await this.storage.removeItem(QUARANTINE_STORAGE_KEY);
      } catch (error) {
        console.warn('[capability] quarantine clear failed:', error);
      }
    });
  }
}
