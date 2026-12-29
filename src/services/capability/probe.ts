import type {KeyValueStorage} from './quarantine';
import type {ProbeReason, ProbeTarget, ProbeVerdict} from './types';

// Verdicts of the separate-process capability probe (CapabilityProbeService,
// `:capprobe`). The probe touches the OpenCL and Hexagon drivers the way
// llama.rn will; a driver that crashes or hangs there ends only the probe, and
// the broker then keeps the app off that backend instead of dying on it.
//
// The native side answers in `key=value` lines with a `status`:
// - `ok`: the probe ran; the lines say what works.
// - `probe-crashed` / `probe-timeout`: the probe process died or hung.
// - `probe-unavailable` (or anything else): the probe could not run, which
//   says nothing about the drivers, so there is no verdict and the broker
//   plans exactly as it does without a probe.

export const PROBE_STORAGE_KEY = '@pocketpal_ai/capability_probe_v1';

/** Long enough for a first OpenCL compile on a slow phone. */
export const PROBE_TIMEOUT_MS = 15_000;

/** 7 days; a system or llama.rn update changes the fingerprint sooner. */
export const PROBE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * A known-bad OpenCL driver. `device` matches the GL renderer or the OpenCL
 * device name; `driver`, when set, must also match the OpenCL driver version.
 */
export interface OpenClDenyRule {
  device: RegExp;
  driver?: RegExp;
}

/**
 * OpenCL drivers that crash or end the app in llama.rn. Add an entry only with
 * a crash report behind it; none is known yet.
 */
export const OPENCL_DENYLIST: readonly OpenClDenyRule[] = [];

export type ProbeLines = Record<string, string>;

/** Parse `key=value` lines; lines without `=` are skipped. */
export function parseProbeLines(text: string | null | undefined): ProbeLines {
  const lines: ProbeLines = {};
  for (const line of (text ?? '').split('\n')) {
    const split = line.indexOf('=');
    if (split <= 0) {
      continue;
    }
    lines[line.slice(0, split).trim()] = line.slice(split + 1).trim();
  }
  return lines;
}

/**
 * llama.rn's OpenCL backend only knows Adreno (device name has `Adreno` or
 * `Qualcomm`, or version has `Adreno`) and Intel (name has `Intel`); on any
 * other GPU it calls exit(), taking the app with it.
 */
function isOpenClFamilyKnown(lines: ProbeLines): boolean {
  const name = lines['opencl.device.name'] ?? '';
  const version = lines['opencl.device.version'] ?? '';
  return (
    name.includes('Adreno') ||
    name.includes('Qualcomm') ||
    version.includes('Adreno') ||
    name.includes('Intel')
  );
}

function isDenylisted(
  lines: ProbeLines,
  denylist: readonly OpenClDenyRule[],
): boolean {
  const names = [lines['gl.renderer'], lines['opencl.device.name']].filter(
    (name): name is string => !!name,
  );
  const driver = lines['opencl.device.driver'] ?? '';
  return denylist.some(
    rule =>
      names.some(name => rule.device.test(name)) &&
      (!rule.driver || rule.driver.test(driver)),
  );
}

function openClReason(
  lines: ProbeLines,
  denylist: readonly OpenClDenyRule[],
): ProbeReason | undefined {
  if (lines['opencl.loaded'] !== '1') {
    return 'no-library';
  }
  if (!lines['opencl.device.name'] || lines['opencl.context'] !== '0') {
    return 'no-device';
  }
  if (isDenylisted(lines, denylist) || !isOpenClFamilyKnown(lines)) {
    return 'denylisted';
  }
  // The large-buffer build is only a fact: llama.rn checks the compiler
  // accepts that option itself and falls back to regular buffers.
  if (lines['opencl.build.plain'] !== '0') {
    return 'build-failed';
  }
  return undefined;
}

function hexagonReason(lines: ProbeLines): ProbeReason | undefined {
  if (lines['htp.rpcLoaded'] !== '1') {
    return 'no-library';
  }
  // A DSP that answers "no compute DSP" is a no; a failed query is unknown.
  if (lines['htp.cdspErr'] === '0' && lines['htp.cdsp'] === '0') {
    return 'no-dsp';
  }
  if (!lines['htp.arch']) {
    return 'unknown-arch';
  }
  if (lines['htp.skeletonOk'] !== '1') {
    return 'no-skeleton';
  }
  return undefined;
}

/**
 * The verdict for one backend from the probe's lines; `undefined` when the
 * probe could not run (no information, so nothing changes).
 */
export function verdictFromLines(
  target: ProbeTarget,
  lines: ProbeLines,
  denylist: readonly OpenClDenyRule[] = OPENCL_DENYLIST,
): ProbeVerdict | undefined {
  const status = lines.status;
  if (status === 'probe-crashed' || status === 'probe-timeout') {
    return {available: false, reason: status, facts: lines};
  }
  if (status !== 'ok') {
    return undefined;
  }
  const reason =
    target === 'opencl' ? openClReason(lines, denylist) : hexagonReason(lines);
  return reason
    ? {available: false, reason, facts: lines}
    : {available: true, facts: lines};
}

interface StoredProbe {
  fingerprint: string;
  target: ProbeTarget;
  /** The probe's raw lines; the verdict is derived on read. */
  lines: ProbeLines;
  at: number;
}

export interface ProbeDeps {
  /** Runs the native probe; null where there is none (iOS, tests). */
  run: ((target: ProbeTarget, timeoutMs: number) => Promise<string>) | null;
  storage: KeyValueStorage;
  now: () => number;
  denylist?: readonly OpenClDenyRule[];
  timeoutMs?: number;
  ttlMs?: number;
}

/**
 * Probes each backend at most once per device build: the answer is kept in
 * memory for the session and stored (except a timeout, which may just be a
 * slow first compile) so later sessions skip the probe process.
 */
export class CapabilityProbe {
  private readonly session = new Map<
    string,
    Promise<ProbeVerdict | undefined>
  >();
  private stored: StoredProbe[] | null = null;
  private loadPromise: Promise<StoredProbe[]> | null = null;
  private writeChain: Promise<void> = Promise.resolve();
  private generation = 0;

  constructor(private readonly deps: ProbeDeps) {}

  /** The verdict for `target` on this device build, probing when needed. */
  verdict(
    target: ProbeTarget,
    fingerprint: string,
  ): Promise<ProbeVerdict | undefined> {
    if (!this.deps.run) {
      return Promise.resolve(undefined);
    }
    const key = `${fingerprint}|${target}`;
    let pending = this.session.get(key);
    if (!pending) {
      pending = this.lookup(target, fingerprint);
      this.session.set(key, pending);
    }
    return pending;
  }

  private toVerdict(target: ProbeTarget, lines: ProbeLines) {
    return verdictFromLines(target, lines, this.deps.denylist);
  }

  private async lookup(
    target: ProbeTarget,
    fingerprint: string,
  ): Promise<ProbeVerdict | undefined> {
    const generation = this.generation;
    const stored = await this.load();
    if (generation !== this.generation) {
      return undefined;
    }
    const ttl = this.deps.ttlMs ?? PROBE_TTL_MS;
    const cached = stored.find(
      entry =>
        entry.fingerprint === fingerprint &&
        entry.target === target &&
        this.deps.now() - entry.at < ttl,
    );
    if (cached) {
      return this.toVerdict(target, cached.lines);
    }

    let text: string;
    try {
      text = await this.deps.run!(
        target,
        this.deps.timeoutMs ?? PROBE_TIMEOUT_MS,
      );
    } catch (error) {
      console.warn('[capability] probe could not run:', error);
      return undefined;
    }
    const lines = parseProbeLines(text);
    const verdict = this.toVerdict(target, lines);
    if (!verdict) {
      console.log(`[capability] probe ${target} gave no verdict:`, lines);
      return undefined;
    }
    console.log(
      `[capability] probe ${target}:`,
      verdict.available ? 'available' : verdict.reason,
    );
    if (generation === this.generation && verdict.reason !== 'probe-timeout') {
      await this.save({fingerprint, target, lines, at: this.deps.now()});
    }
    return verdict;
  }

  private async load(): Promise<StoredProbe[]> {
    if (this.stored !== null) {
      return this.stored;
    }
    if (!this.loadPromise) {
      const gen = this.generation;
      this.loadPromise = (async () => {
        let parsed: unknown = [];
        try {
          const raw = await this.deps.storage.getItem(PROBE_STORAGE_KEY);
          parsed = raw ? JSON.parse(raw) : [];
        } catch (error) {
          console.warn('[capability] probe cache read failed:', error);
        }
        const loaded = Array.isArray(parsed)
          ? parsed.filter(
              (e): e is StoredProbe =>
                typeof e?.fingerprint === 'string' &&
                (e.target === 'opencl' || e.target === 'hexagon') &&
                typeof e.lines === 'object' &&
                e.lines !== null &&
                !Array.isArray(e.lines) &&
                (e.lines.status === 'ok' ||
                  e.lines.status === 'probe-crashed') &&
                Object.values(e.lines).every(
                  value => typeof value === 'string',
                ) &&
                typeof e.at === 'number',
            )
          : [];
        if (this.generation === gen && this.stored === null) {
          this.stored = loaded;
        }
        return this.stored ?? loaded;
      })().finally(() => {
        this.loadPromise = null;
      });
    }
    return this.loadPromise;
  }

  private enqueueWrite(op: () => Promise<void>): Promise<void> {
    this.writeChain = this.writeChain.then(op, op);
    return this.writeChain;
  }

  private async save(entry: StoredProbe): Promise<void> {
    // lookup already loaded storage. Enqueue the write before clear can
    // advance the generation and enqueue removal of the saved answers.
    const kept = (this.stored ?? []).filter(
      e => e.fingerprint === entry.fingerprint && e.target !== entry.target,
    );
    const snapshot = [...kept, entry];
    this.stored = snapshot;
    await this.enqueueWrite(async () => {
      try {
        await this.deps.storage.setItem(
          PROBE_STORAGE_KEY,
          JSON.stringify(snapshot),
        );
      } catch (error) {
        console.warn('[capability] probe cache write failed:', error);
      }
    });
  }

  async clear(): Promise<void> {
    this.generation++;
    this.loadPromise = null;
    this.session.clear();
    this.stored = [];
    await this.enqueueWrite(async () => {
      try {
        await this.deps.storage.removeItem(PROBE_STORAGE_KEY);
      } catch (error) {
        console.warn('[capability] probe cache clear failed:', error);
      }
    });
  }
}
