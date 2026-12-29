// Shapes for the capability broker: which compute backend a model load may use
// on this phone, and which ones failed before and stay skipped.

import type {MemoryPlanInput} from '../../utils/memoryEstimator';

export interface PromptRouting {
  /** First prompt length with a certified OpenCL advantage on this device. */
  crossoverPromptTokens?: number;
  promptTokens: number;
  /** Working set retained during the switch, zero after releasing the old model. */
  residentBytes: number;
  memory?: Omit<MemoryPlanInput, 'backend' | 'nGpuLayers' | 'flashAttn'>;
}

/** Android compute backends, fastest first. `cpu` always works and is last. */
export type BackendId = 'hexagon' | 'opencl' | 'cpu';

/** Ladder order, fastest first. */
export const BACKEND_ORDER: readonly BackendId[] = ['hexagon', 'opencl', 'cpu'];

/**
 * Why a backend is left out of a load plan.
 *
 * - `quarantined`: it failed to init for this model on this device build.
 * - `above-preference`: it ranks above the user's selection; a fallback never
 *   climbs up the ladder.
 * - `no-device`: llama.rn does not report the device for this backend.
 * - `probe-crashed`, `probe-timeout`: the capability probe crashed or hung on
 *   this backend in its own process; loading it here would end the app. These
 *   (and `denylisted`) skip even the user's own selection.
 * - `denylisted`: its driver is on a known-bad list, or llama.rn would exit on
 *   it (see `probe.ts`).
 * - `probe-failed`: the probe ran cleanly and found it unusable; skipped as a
 *   fallback only.
 * - `emulator`: GPU backends are not used on an emulator.
 * - `no-adreno`: OpenCL needs an Adreno GPU.
 * - `missing-cpu-features`: OpenCL needs the i8mm and dotprod CPU features.
 * - `gpu-unknown`: the GPU check could not confirm OpenCL support.
 * - `quant-unsupported`: OpenCL only runs Q4_0 and Q6_K models.
 * - `flash-attn-unsupported`: OpenCL needs flash attention off.
 */
export type DenyReason =
  | 'quarantined'
  | 'above-preference'
  | 'no-device'
  | 'probe-crashed'
  | 'probe-timeout'
  | 'denylisted'
  | 'probe-failed'
  | 'emulator'
  | 'no-adreno'
  | 'missing-cpu-features'
  | 'gpu-unknown'
  | 'quant-unsupported'
  | 'flash-attn-unsupported';

/**
 * Why a backend was quarantined. The separate-process probe adds more later.
 *
 * - `init-error`: llama.rn threw its typed init error and a lower backend
 *   loaded.
 * - `native-crash`: the app process died during a load on it (see
 *   `sentinel.ts`).
 */
export type QuarantineReason = 'init-error' | 'native-crash';

export const QUARANTINE_REASONS: readonly QuarantineReason[] = [
  'init-error',
  'native-crash',
];

/** What the phone reports about its backends, read only when a plan needs it. */
export interface CapabilityReport {
  /** llama.rn device name of a usable Hexagon session (e.g. `HTP0`). */
  hexagonDevice?: string;
  /** llama.rn device name of the GPU (OpenCL) backend. */
  openclDevice?: string;
  /** The existing GPU check (`checkGpuSupport`) result. */
  gpu: {
    isSupported: boolean;
    reason?:
      | 'ios_version'
      | 'no_adreno'
      | 'missing_cpu_features'
      | 'simulator'
      | 'unknown';
  };
  /** Separate-process probe verdicts, when the probe ran (see `probe.ts`). */
  probe?: Partial<Record<ProbeTarget, ProbeVerdict>>;
}

/** A backend that failed for one model on one device build. */
export interface QuarantineEntry {
  /** Device build plus llama.rn build: a system or engine update clears it. */
  fingerprint: string;
  /** The model file's SHA-256, or `id:<model id>:<size>` before it is hashed. */
  modelSha256: string;
  backend: BackendId;
  nGpuLayers: number;
  reason: QuarantineReason;
  /** Epoch milliseconds. */
  at: number;
}

/** The load settings a rung changes; everything else stays the user's. */
export interface BackendParams {
  devices?: string[];
  /** Read for the load sentinel only; a rung never changes it. */
  n_ctx?: number;
  n_gpu_layers?: number;
  flash_attn_type?: 'auto' | 'on' | 'off';
}

/** One step of the ladder: the backend and the settings to load it with. */
export interface BackendRung {
  backend: BackendId;
  /** Applied over the user's settings; empty for the user's own selection. */
  overrides: BackendParams;
}

export interface BackendDenial {
  backend: BackendId;
  reason: DenyReason;
}

/** Ordered rungs to try (the user's selection first, `cpu` always last). */
export interface BackendPlan {
  preferred: BackendId;
  rungs: BackendRung[];
  denied: BackendDenial[];
}

/** Backends the separate-process probe checks; `cpu` needs none. */
export type ProbeTarget = 'opencl' | 'hexagon';

/**
 * Why the probe found a backend unusable.
 *
 * - `probe-crashed`: the probe process died on it (a driver crash or exit).
 * - `probe-timeout`: the probe did not answer in time and was killed.
 * - `denylisted`: a known-bad driver, or a GPU llama.rn's OpenCL exits on.
 * - `no-library`: `libOpenCL.so` or `libcdsprpc.so` does not load.
 * - `no-device`: OpenCL has no GPU device or context.
 * - `build-failed`: the vendor compiler rejected a trivial kernel.
 * - `no-dsp`: FastRPC reports no compute DSP.
 * - `unknown-arch`: the Hexagon arch could not be read.
 * - `no-skeleton`: no packaged HTP skeleton matches the arch.
 */
export type ProbeReason =
  | 'probe-crashed'
  | 'probe-timeout'
  | 'denylisted'
  | 'no-library'
  | 'no-device'
  | 'build-failed'
  | 'no-dsp'
  | 'unknown-arch'
  | 'no-skeleton';

/** What the probe says about one backend on this phone. */
export interface ProbeVerdict {
  available: boolean;
  reason?: ProbeReason;
  /** The probe's raw `key=value` facts (driver, arch, memory), for logs. */
  facts: Record<string, string>;
}
