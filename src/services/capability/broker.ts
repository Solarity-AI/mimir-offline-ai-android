import type {NativeBackendDeviceInfo} from 'llama.rn';

import {LLAMARN_ERROR_PATTERNS} from '../../utils/llamaRnErrors';
import type {GpuCapabilities} from '../../utils/deviceCapabilities';

import {
  backendForDevices,
  buildLadder,
  probeBlocksSelection,
  rungsBelow,
} from './ladder';
import type {Quarantine} from './quarantine';
import {promptPreference} from './router';
import type {LoadAttempt} from './sentinel';
import {
  BACKEND_ORDER,
  BackendId,
  BackendParams,
  BackendPlan,
  CapabilityReport,
  ProbeTarget,
  ProbeVerdict,
  PromptRouting,
  QuarantineEntry,
} from './types';

// Runs one model load through the backend ladder. With nothing quarantined and
// no init failure it calls `init` once with the caller's settings untouched and
// makes no extra native calls, so a working load behaves exactly as before.

export interface BrokerDeps {
  platform: () => string;
  discoverDevices: () => Promise<NativeBackendDeviceInfo[]>;
  checkGpu: () => Promise<GpuCapabilities>;
  /**
   * The separate-process capability probe (see `probe.ts`). Optional: without
   * it, or when it cannot run, plans are made exactly as before.
   */
  probe?: (
    target: ProbeTarget,
    fingerprint: string,
  ) => Promise<ProbeVerdict | undefined>;
  fingerprint: () => Promise<string>;
  quarantine: Quarantine;
  now: () => number;
  /**
   * The load sentinel (see `sentinel.ts`). Optional so a caller without one
   * keeps the plain ladder; the app always passes it.
   */
  sentinel?: LoadGuard;
}

/** The part of `LoadSentinel` the broker drives. */
export interface LoadGuard {
  recover(): Promise<unknown>;
  arm(attempt: LoadAttempt): Promise<void>;
  markLoaded(): Promise<void>;
  disarm(): Promise<void>;
}

export interface BrokerModel {
  /** File name, for the OpenCL weight-type check. */
  filename: string;
  /** Quarantine key: the SHA-256 when known (see `modelQuarantineKey`). */
  key: string;
}

export interface BrokerResult<C, P> {
  ctx: C;
  /** The settings the context actually loaded with. */
  params: P;
  backend: BackendId;
}

/** A llama.rn init failure a different backend may get past. */
export function isBackendInitError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return LLAMARN_ERROR_PATTERNS.modelLoad.test(message);
}

/** Quarantine key for a model: its SHA-256, or a stable id before hashing. */
export function modelQuarantineKey(model: {
  id: string;
  size?: number;
  hash?: string;
}): string {
  return model.hash ? model.hash : `id:${model.id}:${model.size ?? 0}`;
}

/** The probe's verdict for one backend; never throws, `cpu` needs none. */
export async function probeVerdict(
  deps: Pick<BrokerDeps, 'probe'>,
  backend: BackendId,
  fingerprint: string,
): Promise<ProbeVerdict | undefined> {
  if (!deps.probe || backend === 'cpu') {
    return undefined;
  }
  try {
    return await deps.probe(backend, fingerprint);
  } catch {
    return undefined;
  }
}

/**
 * Read the backends the phone reports. Only called when a plan needs it.
 * With `probeFrom`, also the probe verdicts for that backend and every
 * backend below it.
 */
export async function probeCapabilities(
  deps: Pick<BrokerDeps, 'discoverDevices' | 'checkGpu' | 'probe'>,
  probeFrom?: {backend: BackendId; fingerprint: string},
): Promise<CapabilityReport> {
  const probed = probeFrom
    ? BACKEND_ORDER.slice(BACKEND_ORDER.indexOf(probeFrom.backend))
    : [];
  const [devices, gpu, verdicts] = await Promise.all([
    deps.discoverDevices().catch(() => [] as NativeBackendDeviceInfo[]),
    deps
      .checkGpu()
      .catch((): GpuCapabilities => ({isSupported: false, reason: 'unknown'})),
    Promise.all(
      probed.map(backend =>
        probeVerdict(deps, backend, probeFrom!.fingerprint),
      ),
    ),
  ]);
  const probe: CapabilityReport['probe'] = {};
  probed.forEach((backend, i) => {
    if (backend !== 'cpu' && verdicts[i]) {
      probe[backend] = verdicts[i];
    }
  });
  const hexagon = devices.find(
    d => d.deviceName?.startsWith('HTP') && !/[*?]/.test(d.deviceName),
  );
  const opencl = devices.find(d => d.type === 'gpu');
  return {
    hexagonDevice: hexagon?.deviceName,
    openclDevice: opencl?.deviceName,
    gpu: {isSupported: gpu.isSupported, reason: gpu.reason},
    ...(Object.keys(probe).length > 0 ? {probe} : {}),
  };
}

async function safeFingerprint(deps: BrokerDeps): Promise<string> {
  try {
    return (await deps.fingerprint()) || 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Load with the user's resolved settings; on a typed llama.rn init error try
 * each remaining backend down the ladder once, ending with CPU. A failed
 * backend is quarantined only once a lower one loads, so a broken model file
 * (which fails everywhere) never quarantines a working backend.
 */
export async function initWithFallback<P extends BackendParams, C>(args: {
  params: P;
  model: BrokerModel;
  routing?: PromptRouting;
  init: (params: P) => Promise<C>;
  deps: BrokerDeps;
}): Promise<BrokerResult<C, P>> {
  const {params, model, init, deps} = args;
  const preferred = backendForDevices(params.devices);

  // iOS (Metal) has no ladder, no sentinel and nothing to fall back to.
  if (deps.platform() !== 'android') {
    return {ctx: await init(params), params, backend: preferred};
  }

  const automatic = promptPreference(args.routing);
  const guard = deps.sentinel;
  if (!guard && !automatic && preferred === 'cpu') {
    return {ctx: await init(params), params, backend: preferred};
  }

  // A crash the last process left behind becomes a quarantine entry first.
  await guard?.recover();
  const fingerprint = await safeFingerprint(deps);

  // Every attempt is wrapped in the sentinel, so a native crash on a fallback
  // rung is blamed on that rung, not on the selection.
  const attemptInit = async (backend: BackendId, attempt: P): Promise<C> => {
    await guard?.arm({
      modelSha256: model.key,
      backend,
      nGpuLayers: attempt.n_gpu_layers ?? 0,
      ctx: attempt.n_ctx ?? 0,
      fingerprint,
    });
    let ctx: C;
    try {
      ctx = await init(attempt);
    } catch (error) {
      await guard?.disarm(); // a clean load failure
      throw error;
    }
    await guard?.markLoaded();
    return ctx;
  };

  // Android CPU has nothing to fall back to.
  if (automatic === 'cpu' || (!automatic && preferred === 'cpu')) {
    const cpu = automatic
      ? {...params, devices: ['CPU'], n_gpu_layers: 0}
      : params;
    return {ctx: await attemptInit('cpu', cpu), params: cpu, backend: 'cpu'};
  }

  const quarantined = await deps.quarantine.backendsFor(fingerprint, model.key);

  let plan: BackendPlan | null = null;
  const getPlan = async () => {
    if (!plan) {
      plan = buildLadder({
        preferred,
        routing:
          args.routing && params.n_ctx !== args.routing.memory?.nCtx
            ? {...args.routing, memory: undefined}
            : args.routing,
        request: {
          nGpuLayers: params.n_gpu_layers,
          flashAttnType: params.flash_attn_type,
          modelFilename: model.filename,
        },
        report: await probeCapabilities(deps, {
          backend: automatic ?? preferred,
          fingerprint,
        }),
        quarantined,
      });
      if (plan.denied.length > 0) {
        console.log('[capability] denied backends:', plan.denied);
      }
    }
    return plan;
  };

  // The user's selection first, unless it already failed here before or the
  // probe saw it crash, hang or hit a denylisted driver in its own process.
  const selectionVerdict = automatic
    ? undefined
    : await probeVerdict(deps, preferred, fingerprint);
  if (probeBlocksSelection(selectionVerdict)) {
    console.warn(
      `[capability] probe: ${preferred} ${selectionVerdict.reason}, skipping it`,
    );
  }
  const queue =
    automatic ||
    quarantined.has(preferred) ||
    probeBlocksSelection(selectionVerdict)
      ? (await getPlan()).rungs
      : [{backend: preferred, overrides: {}}];

  const failed: QuarantineEntry[] = [];
  let lastError: unknown;
  for (let i = 0; i < queue.length; i++) {
    const rung = queue[i];
    const attempt = {...params, ...rung.overrides} as P;
    try {
      const ctx = await attemptInit(rung.backend, attempt);
      await deps.quarantine.record(...failed);
      if (rung.backend !== (automatic ?? preferred)) {
        console.warn(
          `[capability] loaded on ${rung.backend} instead of ${automatic ?? preferred}`,
        );
      }
      return {ctx, params: attempt, backend: rung.backend};
    } catch (error) {
      if (rung.backend === 'cpu' || !isBackendInitError(error)) {
        throw error;
      }
      lastError = error;
      console.warn(`[capability] ${rung.backend} init failed:`, error);
      failed.push({
        fingerprint,
        modelSha256: model.key,
        backend: rung.backend,
        nGpuLayers: attempt.n_gpu_layers ?? 0,
        reason: 'init-error',
        at: deps.now(),
      });
      if (i === queue.length - 1) {
        queue.push(...rungsBelow(await getPlan(), rung.backend));
      }
    }
  }
  // Unreachable: the plan always ends with CPU, whose failure throws above.
  throw lastError;
}
