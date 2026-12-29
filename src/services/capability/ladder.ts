import {detectQuantizationType} from '../../utils/deviceSelection';

import {routePrompt} from './router';
import {
  BACKEND_ORDER,
  BackendDenial,
  BackendId,
  BackendPlan,
  BackendRung,
  CapabilityReport,
  DenyReason,
  ProbeVerdict,
  PromptRouting,
} from './types';

// Pure ladder planning: no native calls, no storage. The broker feeds it the
// user's resolved selection, a capability report and the quarantined backends.

/** OpenCL in llama.cpp only has kernels for these weight types. */
const OPENCL_QUANTS = ['q4_0', 'q6_k'];

/** GPU layers for an OpenCL fallback when the selection offloaded none. */
const FULL_OFFLOAD_LAYERS = 99;

/**
 * Backend the resolved Android device selection runs on. Mirrors
 * `inferBackendType` for explicit devices: `CPU` (or nothing) is CPU, any `HTP`
 * session is Hexagon, any other named device is the GPU (OpenCL).
 */
export function backendForDevices(devices: string[] | undefined): BackendId {
  if (!devices?.length || devices.every(name => name === 'CPU')) {
    return 'cpu';
  }
  if (devices.some(name => name.startsWith('HTP'))) {
    return 'hexagon';
  }
  return 'opencl';
}

export interface LadderInput {
  /** Backend of the user's resolved selection (the existing preference). */
  preferred: BackendId;
  /** Only for automatic routing, never an explicit user selection. */
  routing?: PromptRouting;
  request: {
    nGpuLayers?: number;
    flashAttnType?: 'auto' | 'on' | 'off';
    modelFilename: string;
  };
  report: CapabilityReport;
  quarantined: ReadonlySet<BackendId>;
}

const GPU_REASON_TO_DENY: Record<
  NonNullable<CapabilityReport['gpu']['reason']>,
  DenyReason
> = {
  simulator: 'emulator',
  no_adreno: 'no-adreno',
  missing_cpu_features: 'missing-cpu-features',
  ios_version: 'gpu-unknown',
  unknown: 'gpu-unknown',
};

/**
 * Probe verdicts that mean a load on the backend would end the app (a driver
 * crash, hang or exit), so even the user's own selection is skipped.
 */
export function probeBlocksSelection(
  verdict: ProbeVerdict | undefined,
): verdict is ProbeVerdict & {
  reason: 'probe-crashed' | 'probe-timeout' | 'denylisted';
} {
  return (
    !!verdict &&
    !verdict.available &&
    (verdict.reason === 'probe-crashed' ||
      verdict.reason === 'probe-timeout' ||
      verdict.reason === 'denylisted')
  );
}

// What the separate-process probe says about a backend. A clean negative
// (library missing, kernel build rejected) only skips a fallback: on the
// user's selection llama.rn fails cleanly and the ladder handles it.
function probeDenial(
  backend: BackendId,
  report: CapabilityReport,
  isSelection: boolean,
): DenyReason | null {
  const verdict = backend === 'cpu' ? undefined : report.probe?.[backend];
  if (!verdict || verdict.available) {
    return null;
  }
  if (probeBlocksSelection(verdict)) {
    return verdict.reason;
  }
  return isSelection ? null : 'probe-failed';
}

// Checks for a backend the user did not pick, reached only as a fallback. The
// user's own selection is never second-guessed by these heuristics so a load
// that works today keeps loading exactly the same way.
function fallbackDenial(
  backend: BackendId,
  input: LadderInput,
): DenyReason | null {
  const {report, request} = input;
  if (backend === 'hexagon') {
    // Hexagon is the top rung, so it is never below a selection; kept total.
    return report.hexagonDevice ? null : 'no-device';
  }
  if (backend === 'opencl') {
    if (!report.openclDevice) {
      return 'no-device';
    }
    if (!report.gpu.isSupported) {
      return GPU_REASON_TO_DENY[report.gpu.reason ?? 'unknown'];
    }
    const quant = detectQuantizationType(request.modelFilename);
    // An unknown quant is allowed, as validateModelQuantizationForDevice does.
    if (quant !== null && !OPENCL_QUANTS.includes(quant)) {
      return 'quant-unsupported';
    }
    if ((request.flashAttnType ?? 'off') !== 'off') {
      return 'flash-attn-unsupported';
    }
  }
  return null;
}

function offloadLayers(input: LadderInput) {
  const layers = input.request.nGpuLayers;
  return layers && layers > 0 ? layers : FULL_OFFLOAD_LAYERS;
}

function fallbackOverrides(
  backend: BackendId,
  input: LadderInput,
): BackendRung['overrides'] {
  const {report, request} = input;
  if (backend === 'hexagon') {
    return {devices: [report.hexagonDevice!], n_gpu_layers: request.nGpuLayers};
  }
  if (backend === 'opencl') {
    return {
      devices: [report.openclDevice!],
      n_gpu_layers: offloadLayers(input),
    };
  }
  // Same shape resolveDeviceSelection uses for an Android CPU selection.
  return {devices: ['CPU'], n_gpu_layers: 0};
}

/**
 * Build the ordered backends to try: start at the user's selection, drop
 * quarantined and unavailable backends below it, and always end with `cpu`.
 */
export function buildLadder(input: LadderInput): BackendPlan {
  const {quarantined} = input;
  const automatic = routePrompt(input.routing, offloadLayers(input));
  const preferred = automatic ?? input.preferred;
  const start = BACKEND_ORDER.indexOf(preferred);
  const rungs: BackendRung[] = [];
  const denied: BackendDenial[] = [];

  BACKEND_ORDER.forEach((backend, index) => {
    if (backend === 'cpu') {
      return; // appended last, unconditionally
    }
    if (index < start) {
      denied.push({backend, reason: 'above-preference'});
      return;
    }
    if (quarantined.has(backend)) {
      denied.push({backend, reason: 'quarantined'});
      return;
    }
    // Automatic routing is never an explicit device selection.
    if (!automatic && backend === preferred) {
      const blocked = probeDenial(backend, input.report, true);
      if (blocked) {
        denied.push({backend, reason: blocked});
      } else {
        rungs.push({backend, overrides: {}});
      }
      return;
    }
    const reason =
      fallbackDenial(backend, input) ??
      probeDenial(backend, input.report, false);
    if (reason) {
      denied.push({backend, reason});
      return;
    }
    rungs.push({backend, overrides: fallbackOverrides(backend, input)});
  });

  rungs.push({
    backend: 'cpu',
    overrides:
      !automatic && preferred === 'cpu' ? {} : fallbackOverrides('cpu', input),
  });

  return {preferred, rungs, denied};
}

/** The rungs strictly below `backend` in a plan. */
export function rungsBelow(
  plan: BackendPlan,
  backend: BackendId,
): BackendRung[] {
  const floor = BACKEND_ORDER.indexOf(backend);
  return plan.rungs.filter(rung => BACKEND_ORDER.indexOf(rung.backend) > floor);
}
