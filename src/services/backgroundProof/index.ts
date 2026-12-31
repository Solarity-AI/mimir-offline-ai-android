/**
 * Background proof run (#122): an adb-only test trigger that loads a
 * downloaded model and writes answers the way a local chat does, while the
 * app is in the background (a locked, dozing phone). Started only by
 * `BackgroundProofService`, which only the adb shell can start; nothing in
 * the app's screens reaches it. It writes no chat, uses no network and logs
 * counts only (never the answer text) under the `[BackgroundProof]` tag.
 *
 * It uses the chat's own pieces: `modelStore.selectModel` (the memory check
 * and load settings), the generation lease, `localChatEngine`, `runAgent` and
 * the local chat's completion defaults, stop words and thinking budget.
 */
import {AppState} from 'react-native';
import {runInAction, toJS} from 'mobx';
import * as RNFS from '@dr.pogodin/react-native-fs';
import type {JinjaFormattedChatResult} from 'llama.rn';

import {modelStore} from '../../store';
import {defaultCompletionParams} from '../../utils/completionSettingsVersions';
import {
  ApiCompletionParams,
  CompletionParams,
  CompletionResult,
  toApiCompletionParams,
} from '../../utils/completionTypes';
import {assembleMessages} from '../../utils/systemPromptResolver';
import {
  clampEffort,
  resolveReasoningCapability,
} from '../../utils/reasoningCapability';
import {serverStore} from '../../store';
import {withMakerSampling} from '../../utils/makerSampling';
import {ModelOrigin, type Model} from '../../utils/types';
import {
  replyStops,
  thinkingBudgetForContext,
  withThinkingBudget,
} from '../templates';
import {localChatEngine} from '../templates/localChat';
import {runAgent} from '../agent';

export const BACKGROUND_PROOF_TASK = 'MimirBackgroundProof';
export const DEFAULT_PROOF_PROMPT = 'Explain how tides work in detail';
export const MAX_PROOF_RUNS = 10;
export const MAX_PROOF_THREADS = 16;
/** How often a run reports its tokens and characters so far. */
export const PROGRESS_EVERY_MS = 10_000;
const AUTO_RELEASE_REASON = 'background-proof';
const LIBRARY_WAIT_MS = 60_000;

export type ProofRequest = {
  /** Needles, loaded in this order; several make a switch test. */
  models: string[];
  /** Answers per model; 0 loads only. */
  runs: number;
  prompt: string;
  /** A GGUF pushed into the app's own external files folder to register. */
  importPath?: string;
  /** Load with this many threads instead of the n_threads setting. */
  threads?: number;
};

const parseFiniteExtra = (value: unknown): number | undefined => {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return undefined;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
};

/** Reads the service's extras; null when no model is named. */
export function parseProofRequest(data: unknown): ProofRequest | null {
  const raw = (data ?? {}) as Record<string, unknown>;
  const models = (typeof raw.model === 'string' ? raw.model : '')
    .split(',')
    .map(needle => needle.trim())
    .filter(Boolean);
  if (models.length === 0) {
    return null;
  }
  const asked = parseFiniteExtra(raw.runs);
  const runs =
    asked !== undefined
      ? Math.min(MAX_PROOF_RUNS, Math.max(0, Math.round(asked)))
      : 3;
  const prompt =
    typeof raw.prompt === 'string' && raw.prompt.trim()
      ? raw.prompt.trim()
      : DEFAULT_PROOF_PROMPT;
  const importPath =
    typeof raw.import === 'string' && raw.import.trim()
      ? raw.import.trim()
      : undefined;
  const threadsAsked = parseFiniteExtra(raw.threads);
  const threads =
    threadsAsked !== undefined && threadsAsked >= 1
      ? Math.min(MAX_PROOF_THREADS, Math.round(threadsAsked))
      : undefined;
  return {
    models,
    runs,
    prompt,
    ...(importPath ? {importPath} : {}),
    ...(threads ? {threads} : {}),
  };
}

/**
 * Only a `.gguf` directly inside the app's own external files folder may be
 * registered: adb can push there, no other app can, and nothing is copied.
 */
export function isImportablePath(
  path: string,
  appFilesDir: string | undefined,
): boolean {
  if (!appFilesDir || !path.toLowerCase().endsWith('.gguf')) {
    return false;
  }
  const rest = path.startsWith(`${appFilesDir}/`)
    ? path.slice(appFilesDir.length + 1)
    : '';
  return !!rest && !rest.includes('/') && !rest.startsWith('.');
}

/**
 * The downloaded local model the needle names: an exact id or file name
 * first, else the only model whose id, name or file name contains it
 * (case-insensitive). Ambiguous or unknown needles find nothing.
 */
export function findProofModel(
  models: readonly Model[],
  needle: string,
): Model | undefined {
  const local = models.filter(
    m => m.isDownloaded && m.origin !== ModelOrigin.REMOTE,
  );
  const exact = local.find(m => m.id === needle || m.filename === needle);
  if (exact) {
    return exact;
  }
  const lower = needle.toLowerCase();
  const hits = local.filter(m =>
    [m.id, m.name, m.filename].some(v => v?.toLowerCase().includes(lower)),
  );
  return hits.length === 1 ? hits[0] : undefined;
}

/** The completion a fresh local chat sends for one user message. */
export function localChatParams(
  prompt: string,
  model: Model | undefined,
  contextSize: number | undefined,
  promptTokens: number | undefined,
): ApiCompletionParams {
  const settings = withMakerSampling(
    {
      ...defaultCompletionParams,
      include_thinking_in_context: false,
      n_predict: -1,
    },
    model,
  );
  const messages = assembleMessages([], [], [{role: 'user', content: prompt}]);
  const params = toApiCompletionParams({
    ...settings,
    messages,
    stop: replyStops(
      toJS(model?.stopWords),
      model?.thinkingStartTag,
      model?.thinkingEndTag,
    ),
  } as CompletionParams);
  params.reasoning_format = 'auto';
  const capability = resolveReasoningCapability(
    model,
    serverStore.remoteReasoning,
  );
  if (capability.isReasoning !== 'no' && !params.enable_thinking) {
    params.chat_template_kwargs = {
      ...params.chat_template_kwargs,
      enable_thinking: false,
    };
  }
  if (params.reasoning) {
    params.reasoning = {
      ...params.reasoning,
      effort: clampEffort(params.reasoning.effort, capability.effortValues),
    };
  }
  const effort = params.reasoning?.effort;
  if (effort) {
    params.chat_template_kwargs = {
      ...params.chat_template_kwargs,
      reasoning_effort: effort,
    };
  }
  return withThinkingBudget(
    params,
    thinkingBudgetForContext(contextSize, promptTokens),
  ) as ApiCompletionParams;
}

/** Also written here, so adb can read the results when logcat drops JS logs. */
export const PROOF_LOG_FILE = 'background-proof.jsonl';
let logWrites: Promise<unknown> = Promise.resolve();

const log = (event: string, fields: Record<string, unknown> = {}) => {
  const line = JSON.stringify({event, at: Date.now(), ...fields});
  console.log(`[BackgroundProof] ${line}`);
  const dir = RNFS.ExternalDirectoryPath;
  if (dir) {
    logWrites = logWrites
      .then(() =>
        RNFS.appendFile(`${dir}/${PROOF_LOG_FILE}`, `${line}\n`, 'utf8'),
      )
      .catch(() => {});
  }
};

const waitFor = async (ready: () => boolean, ms: number) => {
  const until = Date.now() + ms;
  while (!ready() && Date.now() < until) {
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return ready();
};

/**
 * Counts a run's streamed tokens and characters and reports them every
 * `everyMs`, so a slow or stalled run shows where it is before it ends.
 */
export function progressCounter(
  report: (fields: Record<string, number>) => void,
  everyMs: number = PROGRESS_EVERY_MS,
  now: () => number = Date.now,
) {
  const started = now();
  let last = started;
  let tokens = 0;
  let chars = 0;
  let reasoningChars = 0;
  return (delta: {content?: string; reasoningContent?: string}) => {
    tokens += 1;
    // localChatEngine publishes the current text, including previous tokens.
    // An omitted field leaves its channel untouched.
    chars = delta.content?.length ?? chars;
    reasoningChars = delta.reasoningContent?.length ?? reasoningChars;
    const t = now();
    if (t - last >= everyMs) {
      last = t;
      report({
        tokens,
        chars,
        reasoning_chars: reasoningChars,
        ms: t - started,
      });
    }
  };
}

async function oneRun(
  modelId: string,
  prompt: string,
  onToken: (delta: {content?: string; reasoningContent?: string}) => void,
): Promise<CompletionResult | undefined> {
  const lease = await modelStore.acquireGeneration();
  if (!lease) {
    throw new Error('no model is loaded');
  }
  try {
    if (modelStore.activeModelId !== modelId) {
      throw new Error('model changed before generation');
    }
    const context = modelStore.context;
    const model = modelStore.activeModel;
    const contextSize = modelStore.activeModelCaps.effectiveContextLength;
    const draft = localChatParams(prompt, model, contextSize, undefined);
    let template: JinjaFormattedChatResult | undefined;
    let promptTokens: number | undefined;
    if (context) {
      try {
        template = (await context.getFormattedChat(
          draft.messages ?? [],
          undefined,
          {
            jinja: true,
            enable_thinking: draft.enable_thinking,
            reasoning_format: 'auto',
          },
        )) as JinjaFormattedChatResult;
        if (template?.prompt) {
          promptTokens = (await context.tokenize(template.prompt)).tokens
            .length;
        }
      } catch {
        // Completion reports a real template error the usual way.
      }
    }
    const params = localChatParams(prompt, model, contextSize, promptTokens);
    const mayThink =
      !!model?.thinkingStartTag ||
      resolveReasoningCapability(model, serverStore.remoteReasoning)
        .isReasoning !== 'no';
    const events = runAgent({
      engine: localChatEngine(lease.engine, {
        signal: lease.signal,
        mayThink,
        room: contextSize
          ? Math.max(0, contextSize - (promptTokens ?? 0))
          : undefined,
        template,
        tokenizer: context,
      }),
      initialParams: params,
      allowedTalentNames: [],
      talentLookup: () => undefined,
      triggerMarkers: [],
      messageId: 'background-proof',
      signal: lease.signal,
    });
    let final: CompletionResult | undefined;
    for await (const event of events) {
      if (event.type === 'token') {
        onToken(event.delta);
      } else if (event.type === 'run_finished') {
        final = event.result.finalResult;
      }
    }
    if (
      !final ||
      final.interrupted ||
      lease.signal.aborted ||
      modelStore.activeModelId !== modelId ||
      modelStore.context !== context
    ) {
      throw new Error('generation interrupted or model changed');
    }
    return final;
  } finally {
    lease.end();
  }
}

async function registerImport(path: string): Promise<void> {
  if (!isImportablePath(path, RNFS.ExternalDirectoryPath)) {
    log('import_refused', {reason: 'not a .gguf in the app files folder'});
    return;
  }
  if (modelStore.models.some(m => m.fullPath === path && m.isDownloaded)) {
    return;
  }
  if (!(await RNFS.exists(path))) {
    log('import_refused', {reason: 'file not found'});
    return;
  }
  await modelStore.addLocalModel(path);
  log('imported', {file: path.split('/').pop()});
}

async function proveModel(
  needle: string,
  request: ProofRequest,
  touchedModelIds: Set<string>,
) {
  const model = findProofModel(modelStore.models, needle);
  if (!model) {
    log('refused', {
      model: needle,
      reason: 'no single downloaded model matches',
    });
    return;
  }
  const previous = modelStore.activeModelId;
  const t0 = Date.now();
  if (request.threads && modelStore.activeModelId === model.id) {
    // Already loaded with the n_threads setting: load again with the override.
    await modelStore.manualReleaseContext();
  }
  if (modelStore.activeModelId !== model.id || !modelStore.context) {
    touchedModelIds.add(model.id);
    try {
      await modelStore.selectModel(model);
    } catch (e) {
      log('refused', {model: model.id, reason: (e as Error)?.message});
      return;
    }
  } else {
    touchedModelIds.add(model.id);
  }
  if (modelStore.activeModelId !== model.id || !modelStore.context) {
    log('refused', {model: model.id, reason: 'model did not load'});
    return;
  }
  log('loaded', {
    model: model.id,
    previous: previous ?? null,
    bytes: model.size,
    load_ms: Date.now() - t0,
    n_ctx: modelStore.activeModelCaps.effectiveContextLength,
    n_threads:
      modelStore.threadOverride ?? modelStore.contextInitParams.n_threads,
    use_mmap: modelStore.contextInitParams.use_mmap ?? null,
  });
  for (let run = 1; run <= request.runs; run++) {
    const started = Date.now();
    try {
      const result = await oneRun(
        model.id,
        request.prompt,
        progressCounter(fields =>
          log('progress', {model: model.id, run, ...fields}),
        ),
      );
      log('run', {
        model: model.id,
        run,
        chars: result?.content?.length ?? 0,
        reasoning_chars: result?.reasoning_content?.length ?? 0,
        tokens: result?.tokens_predicted,
        tokens_per_second: result?.timings?.predicted_per_second,
        ms: Date.now() - started,
        eos: result?.stopped_eos,
        limit: result?.stopped_limit,
        word: result?.stopped_word,
      });
    } catch (e) {
      log('run_failed', {model: model.id, run, reason: (e as Error)?.message});
      return {id: model.id, failed: true};
    }
  }
  return {id: model.id, failed: false};
}

/** The headless task `BackgroundProofService` starts. */
export async function runBackgroundProof(data: unknown): Promise<void> {
  const request = parseProofRequest(data);
  if (!request) {
    log('refused', {reason: 'no model named (extra "model")'});
    await logWrites;
    return;
  }
  log('start', {
    models: request.models,
    runs: request.runs,
    threads: request.threads ?? null,
  });
  modelStore.disableAutoRelease(AUTO_RELEASE_REASON);
  runInAction(() => {
    modelStore.threadOverride = request.threads;
  });
  const lastUsed = modelStore.lastUsedModelId;
  const touchedModelIds = new Set<string>();
  let proofModelId: string | undefined;
  try {
    if (!(await waitFor(() => modelStore.libraryReady, LIBRARY_WAIT_MS))) {
      log('refused', {reason: 'model library not ready'});
      return;
    }
    if (request.importPath) {
      await registerImport(request.importPath);
    }
    log('library', {
      models: modelStore.models
        .filter(m => m.isDownloaded && m.origin !== ModelOrigin.REMOTE)
        .map(m => ({file: m.filename, bytes: m.size})),
    });
    for (const needle of request.models) {
      const outcome = await proveModel(needle, request, touchedModelIds);
      if (outcome) {
        proofModelId = outcome.id;
        if (outcome.failed) {
          break;
        }
      }
    }
  } finally {
    runInAction(() => {
      modelStore.threadOverride = undefined;
    });
    modelStore.enableAutoRelease(AUTO_RELEASE_REASON);
    // In the background the app frees its model, as auto-release would have,
    // and shows no model as loaded.
    const userTookOver =
      !!modelStore.activeModelId &&
      !touchedModelIds.has(modelStore.activeModelId);
    const ownsModel =
      !!proofModelId && modelStore.activeModelId === proofModelId;
    if (
      ownsModel &&
      AppState.currentState !== 'active' &&
      modelStore.isAutoReleaseEnabled
    ) {
      try {
        await modelStore.manualReleaseContext();
      } catch {
        // Nothing was loaded.
      }
    }
    // A test run never changes which model the app opens with, unless the user
    // replaced the active model mid-run.
    if (
      !userTookOver &&
      touchedModelIds.size > 0 &&
      (!modelStore.activeModelId ||
        touchedModelIds.has(modelStore.activeModelId)) &&
      (modelStore.lastUsedModelId == null ||
        touchedModelIds.has(modelStore.lastUsedModelId))
    ) {
      runInAction(() => {
        modelStore.lastUsedModelId = lastUsed;
      });
    }
    log('done', {models: request.models});
    await logWrites;
  }
}
