/**
 * Gate definitions for the Galaxy S25 device-gate harness.
 *
 * Pure module: the single source for gate ids, gate sets, per-gate counts and
 * the bench-config each gate pushes to the in-app benchmark runner
 * (`pocketpal://e2e/benchmark`, src/__automation__/screens/BenchmarkRunnerScreen.tsx).
 * `run-gates.sh` reads all of it through `cli.ts`, so the shell holds no
 * second copy of these numbers.
 *
 * Runs directly under Node >= 22.18 (type stripping), so only erasable
 * TypeScript syntax is used here: no enums, namespaces or parameter
 * properties, and type-only imports use `import type`.
 */

export type Backend = 'cpu' | 'gpu' | 'hexagon';

export const BACKENDS: readonly Backend[] = ['cpu', 'gpu', 'hexagon'];

/** Run order: `download` first so the model it re-downloads is in place for
 * `models`, which provisions and hash-checks everything the later gates use. */
export const GATE_IDS = [
  'download',
  'models',
  'benchmark',
  'cycles',
  'cold-load',
  'corrupt',
  'lifecycle',
  'offline',
] as const;

export type GateId = (typeof GATE_IDS)[number];

export const GATE_TITLES: Record<GateId, string> = {
  download: '20 forced download interruptions recover',
  models: 'Test models download and match their pinned SHA-256',
  benchmark: 'pp512/tg128 per backend, median of 5 runs',
  cycles: '100 load/generate/unload cycles with 0 native crashes',
  'cold-load': 'A 7-8B Q4 model cold-loads and generates 10/10 times',
  corrupt: 'Corrupt or wrong-size files never become loadable',
  lifecycle: 'Background/foreground and screen-off pass',
  offline:
    'Chat, documents, speech and the API work in airplane mode with 0 outbound sockets',
};

/** Named gate sets accepted by `--gates`. `mvp` is the issue #22 table. No set
 * holds `offline`: it needs a person at the phone, so it runs only by name. */
export const GATE_SETS: Record<string, readonly GateId[]> = {
  all: GATE_IDS.filter(g => g !== 'offline'),
  mvp: ['download', 'models', 'cycles', 'cold-load', 'corrupt', 'lifecycle'],
  bench: ['models', 'benchmark'],
};

export interface BenchParams {
  pp: number;
  tg: number;
  pl: number;
  nr: number;
}

export const CORRUPT_CASES = [
  'truncated',
  'extended',
  'header',
  'flipped',
] as const;

export type CorruptCase = (typeof CORRUPT_CASES)[number];

/** Counts and bench protocols per gate. `nr: 1` everywhere: the benchmark
 * gate takes its median over separate app launches, not inside one cell. */
export const GATE_PARAMS = {
  models: {bench: {pp: 8, tg: 4, pl: 1, nr: 1}, settleMs: 500},
  benchmark: {
    passes: 5,
    bench: {pp: 512, tg: 128, pl: 1, nr: 1},
    settleMs: 5000,
    /** A pass is a regression when its median pp or tg drops more than this
     * many percent under the committed baseline (benchmark-compare default). */
    regressionPct: 15,
  },
  cycles: {
    /** 50 entries x [cpu, gpu] = 100 alternating CPU/GPU cycles. */
    entries: 50,
    backends: ['cpu', 'gpu'] as Backend[],
    bench: {pp: 64, tg: 32, pl: 1, nr: 1},
    settleMs: 200,
  },
  download: {
    interruptions: 20,
    bench: {pp: 8, tg: 4, pl: 1, nr: 1},
    settleMs: 500,
  },
  'cold-load': {count: 10, bench: {pp: 128, tg: 64, pl: 1, nr: 1}},
  corrupt: {cases: CORRUPT_CASES, bench: {pp: 8, tg: 4, pl: 1, nr: 1}},
  lifecycle: {
    cells: 6,
    bench: {pp: 512, tg: 128, pl: 1, nr: 1},
    settleMs: 2000,
    events: ['background', 'screen-off'],
  },
  offline: {
    steps: ['chat', 'document-chat', 'speech-to-text', 'text-to-speech', 'api'],
    sampleIntervalSec: 5,
    minSamplesPerStep: 3,
  },
} as const;

export interface S25Model {
  key: string;
  id: string;
  quant: string;
  hfModelId: string;
  filename: string;
  size: number;
  sha256: string;
}

export type RoleGate = Exclude<GateId, 'models' | 'benchmark' | 'offline'>;

export interface S25Fixtures {
  device: {name: string; soc: string; slug: string};
  backends: Backend[];
  models: S25Model[];
  roles: {benchmark: string[]} & Record<RoleGate, string>;
}

const SAFE_NAME = /^[A-Za-z0-9._-]+$/;
const HF_REPO = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const SHA256 = /^[0-9a-f]{64}$/;

function fail(msg: string): never {
  throw new Error(`s25-models.json: ${msg}`);
}

/** Validates the parsed `e2e/fixtures/s25-models.json`. Throws on any field
 * the harness would otherwise pass to the phone's shell unchecked. */
export function parseFixtures(raw: unknown): S25Fixtures {
  const f = raw as Partial<S25Fixtures> | null;
  if (!f || typeof f !== 'object') {
    fail('not an object');
  }
  const device = f.device;
  if (!device || !device.name || !device.soc || !SAFE_NAME.test(device.slug)) {
    fail('device needs name, soc and a file-safe slug');
  }
  if (!Array.isArray(f.backends) || f.backends.length === 0) {
    fail('backends must be a non-empty array');
  }
  for (const b of f.backends) {
    if (!BACKENDS.includes(b)) {
      fail(`unknown backend "${b}"`);
    }
  }
  if (!Array.isArray(f.models) || f.models.length === 0) {
    fail('models must be a non-empty array');
  }
  const keys = new Set<string>();
  for (const m of f.models) {
    if (!SAFE_NAME.test(m.key) || keys.has(m.key)) {
      fail(`model key "${m.key}" is missing, unsafe or repeated`);
    }
    keys.add(m.key);
    if (!SAFE_NAME.test(m.id) || !SAFE_NAME.test(m.quant)) {
      fail(`${m.key}: id and quant must be file-safe`);
    }
    if (!HF_REPO.test(m.hfModelId)) {
      fail(`${m.key}: hfModelId must be <author>/<repo>`);
    }
    if (!SAFE_NAME.test(m.filename) || !m.filename.endsWith('.gguf')) {
      fail(`${m.key}: filename must be a file-safe .gguf name`);
    }
    if (!Number.isSafeInteger(m.size) || m.size <= 0) {
      fail(`${m.key}: size must be a positive byte count`);
    }
    if (!SHA256.test(m.sha256)) {
      fail(`${m.key}: sha256 must be 64 lowercase hex characters`);
    }
  }
  const roles = f.roles;
  if (!roles || !Array.isArray(roles.benchmark) || !roles.benchmark.length) {
    fail('roles.benchmark must list at least one model key');
  }
  for (const k of roles.benchmark) {
    if (!keys.has(k)) {
      fail(`roles.benchmark names unknown model "${k}"`);
    }
  }
  const roleGates: RoleGate[] = [
    'download',
    'cycles',
    'cold-load',
    'corrupt',
    'lifecycle',
  ];
  for (const g of roleGates) {
    if (!keys.has(roles[g])) {
      fail(`roles.${g} names unknown model "${roles[g]}"`);
    }
  }
  return f as S25Fixtures;
}

/** Resolves `--gates`: a set name or a comma list of gate ids. Any gate that
 * loads a pinned model pulls in `models` (provision + hash check); `offline`
 * uses what is already on the phone. Returns the gates in run order. Throws on an unknown name. */
export function resolveGates(spec: string): GateId[] {
  const wanted = new Set<GateId>();
  const parts = spec
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    throw new Error('no gates given');
  }
  for (const p of parts) {
    const set = GATE_SETS[p];
    if (set) {
      set.forEach(g => wanted.add(g));
    } else if ((GATE_IDS as readonly string[]).includes(p)) {
      wanted.add(p as GateId);
    } else {
      throw new Error(
        `unknown gate "${p}"; use one of: ${[
          ...Object.keys(GATE_SETS),
          ...GATE_IDS,
        ].join(', ')}`,
      );
    }
  }
  if ([...wanted].some(g => g !== 'download' && g !== 'offline')) {
    wanted.add('models');
  }
  return GATE_IDS.filter(g => wanted.has(g));
}

/** Parses `--backends` (comma list) against the closed backend enum. */
export function resolveBackends(spec: string): Backend[] {
  const out: Backend[] = [];
  for (const raw of spec.split(',')) {
    const b = raw.trim();
    if (!b) {
      continue;
    }
    if (!BACKENDS.includes(b as Backend)) {
      throw new Error(
        `unknown backend "${b}"; use one of: ${BACKENDS.join(', ')}`,
      );
    }
    if (!out.includes(b as Backend)) {
      out.push(b as Backend);
    }
  }
  if (out.length === 0) {
    throw new Error('no backends given');
  }
  return out;
}

export function modelByKey(fx: S25Fixtures, key: string): S25Model {
  const m = fx.models.find(x => x.key === key);
  if (!m) {
    throw new Error(`unknown model key "${key}"`);
  }
  return m;
}

/** Models the `models` gate provisions: every model a selected gate loads.
 * The download gate's model is included too when its gate is not selected. */
export function modelsForGates(fx: S25Fixtures, gates: GateId[]): S25Model[] {
  // A standalone models gate checks the whole supplied fixture. Without
  // another gate there is no role from which to infer a subset.
  if (gates.every(g => g === 'models' || g === 'offline')) {
    return fx.models.slice();
  }
  const keys: string[] = [];
  const add = (k: string) => {
    if (!keys.includes(k)) {
      keys.push(k);
    }
  };
  for (const g of gates) {
    if (g === 'models' || g === 'offline') {
      continue;
    }
    if (g === 'benchmark') {
      fx.roles.benchmark.forEach(add);
    } else {
      add(fx.roles[g]);
    }
  }
  return keys.map(k => modelByKey(fx, k));
}

/** Shape of the bench-config.json the runner screen reads (BenchConfig). */
export interface BenchConfigOut {
  models: Array<{
    id: string;
    hfModelId: string;
    quants: Array<{quant: string; filename: string; size: number}>;
  }>;
  backends: Backend[];
  bench: BenchParams;
  inter_cell_settle_ms?: number;
}

function entry(m: S25Model, id = m.id) {
  return {
    id,
    hfModelId: m.hfModelId,
    quants: [{quant: m.quant, filename: m.filename, size: m.size}],
  };
}

/** Groups models by id so several quants of one model share an entry. */
function grouped(models: S25Model[]): BenchConfigOut['models'] {
  const out: BenchConfigOut['models'] = [];
  for (const m of models) {
    const prior = out.find(e => e.id === m.id && e.hfModelId === m.hfModelId);
    if (prior) {
      prior.quants.push({quant: m.quant, filename: m.filename, size: m.size});
    } else {
      out.push(entry(m));
    }
  }
  return out;
}

const pad = (n: number, width: number) => String(n).padStart(width, '0');

/**
 * The bench-config.json a gate pushes before it launches the runner.
 * `gates` is the resolved run (needed by `models`); `backends` comes from
 * `--backends` and only shapes the benchmark gate.
 */
export function buildBenchConfig(
  gate: GateId,
  fx: S25Fixtures,
  gates: GateId[],
  backends: Backend[],
): BenchConfigOut {
  switch (gate) {
    case 'models': {
      const p = GATE_PARAMS.models;
      return {
        models: grouped(modelsForGates(fx, gates)),
        backends: ['cpu'],
        bench: {...p.bench},
        inter_cell_settle_ms: p.settleMs,
      };
    }
    case 'benchmark': {
      const p = GATE_PARAMS.benchmark;
      return {
        models: grouped(fx.roles.benchmark.map(k => modelByKey(fx, k))),
        backends: [...backends],
        bench: {...p.bench},
        inter_cell_settle_ms: p.settleMs,
      };
    }
    case 'cycles': {
      const p = GATE_PARAMS.cycles;
      const m = modelByKey(fx, fx.roles.cycles);
      const width = String(p.entries).length;
      return {
        models: Array.from({length: p.entries}, (_, i) =>
          entry(m, `cycle-${pad(i + 1, width)}`),
        ),
        backends: [...p.backends],
        bench: {...p.bench},
        inter_cell_settle_ms: p.settleMs,
      };
    }
    case 'lifecycle': {
      const p = GATE_PARAMS.lifecycle;
      const m = modelByKey(fx, fx.roles.lifecycle);
      return {
        models: Array.from({length: p.cells}, (_, i) =>
          entry(m, `life-${i + 1}`),
        ),
        backends: ['cpu'],
        bench: {...p.bench},
        inter_cell_settle_ms: p.settleMs,
      };
    }
    case 'offline':
      throw new Error('the offline gate does not use the benchmark runner');
    case 'download':
    case 'cold-load':
    case 'corrupt': {
      const m = modelByKey(fx, fx.roles[gate]);
      return {
        models: [entry(m)],
        backends: ['cpu'],
        bench: {...GATE_PARAMS[gate].bench},
      };
    }
  }
}

/** Number of runner cells a gate's config produces. */
export function cellCount(cfg: BenchConfigOut): number {
  const quants = cfg.models.reduce((s, m) => s + m.quants.length, 0);
  return quants * cfg.backends.length;
}

const shellQuote = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

/**
 * Shell assignments `run-gates.sh` evaluates once at start: the resolved
 * gate list and every loop count, so the script holds no copy of them.
 * Values are ids and integers from this module, quoted anyway.
 */
export function shellPlan(
  gates: GateId[],
  backends: Backend[],
): Record<string, string> {
  return {
    GATES: gates.join(' '),
    BACKENDS: backends.join(','),
    BENCH_PASSES: String(GATE_PARAMS.benchmark.passes),
    DL_INTERRUPTIONS: String(GATE_PARAMS.download.interruptions),
    COLD_LOAD_COUNT: String(GATE_PARAMS['cold-load'].count),
    CORRUPT_CASES: CORRUPT_CASES.join(' '),
    LIFECYCLE_CELLS: String(GATE_PARAMS.lifecycle.cells),
    OFFLINE_STEPS: GATE_PARAMS.offline.steps.join(' '),
    OFFLINE_INTERVAL_S: String(GATE_PARAMS.offline.sampleIntervalSec),
    OFFLINE_MIN_SAMPLES: String(GATE_PARAMS.offline.minSamplesPerStep),
  };
}

export function renderShellPlan(plan: Record<string, string>): string {
  return Object.entries(plan)
    .map(([k, v]) => `${k}=${shellQuote(v)}`)
    .join('\n');
}
