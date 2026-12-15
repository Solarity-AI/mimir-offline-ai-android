// Shapes for the capability broker: which compute backend a model load may use
// on this phone, and which ones failed before and stay skipped.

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
