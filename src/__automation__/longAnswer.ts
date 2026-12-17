// Reachable only in an E2E bundle. Both the screen and the shell-only
// foreground service run the same 3 fresh turns, without a chat database.
import * as fs from '@dr.pogodin/react-native-fs';
import {
  initLlama,
  type JinjaFormattedChatResult,
  type LlamaContext,
} from 'llama.rn';

import {models} from '../../e2e/fixtures/verified-candidates.json';
import {LocalCompletionEngine} from '../api/completionEngines';
import {urls} from '../config';
import {localChatParams} from '../services/backgroundProof';
import {localChatEngine} from '../services/templates/localChat';
import downloads from '../specs/NativeDownloadModule';
import NativeHardwareInfo from '../specs/NativeHardwareInfo';
import {modelStore} from '../store';
import {
  LONG_ANSWER_PROMPTS,
  PROMPT_IDS,
  visibleText,
  unique5,
} from '../utils/longAnswerProof';
import {stopQuietly} from '../utils/stopQuietly';
import {DEFAULT_BENCH_BASE_PARAMS} from './benchParams';
import type {BenchConfig} from './screens/BenchmarkRunnerScreen';

const dir = fs.ExternalDirectoryPath;
const folder = `${dir}/long-answer`;
const owner = `${fs.DocumentDirectoryPath}/long-answer-owner`;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const settings = {
  n_ctx: 4096,
  n_threads: 4,
  n_gpu_layers: 0,
  use_mmap: true,
  no_extra_bufts: true,
};
let running = false;

// Only the E2E app writes the private marker. Never touch unmarked files or
// the normal ModelStore destination, which can be shared with production.
async function clearOwned() {
  if (await fs.exists(owner)) {
    const hash = await fs.readFile(owner, 'utf8');
    if (!/^[a-f0-9]{64}$/.test(hash)) {
      throw new Error('bad-marker');
    }
    const target = `${folder}/${hash}.gguf`;
    for (const job of await downloads.getActiveDownloads()) {
      if (job.destination === target) {
        await downloads.cancelDownload(job.id);
      }
    }
    for (const file of [target, target + '.part']) {
      if (await fs.exists(file)) {
        if (!(await fs.stat(file)).isFile()) {
          throw new Error('unexpected-directory');
        }
        await fs.unlink(file);
      }
    }
    await fs.unlink(owner);
  }
  if ((await fs.exists(folder)) && (await fs.readDir(folder)).length) {
    throw new Error('unmanaged-file');
  }
}

async function stage(model: (typeof models)[number], config: BenchConfig) {
  const {size, sha256, hfModelId, filename} = model;
  const destination = `${folder}/${sha256}.gguf`;
  await fs.mkdir(folder);
  await clearOwned();
  await fs.writeFile(owner, sha256, 'utf8');
  if (config.preseeded === true) {
    const source = `${dir}/bench-source-${config.runId}.gguf`;
    const stat = await fs.stat(source);
    if (
      !stat.isFile() ||
      Number(stat.size) !== size ||
      (await fs.hash(source, 'sha256')) !== sha256
    ) {
      throw new Error('invalid-source');
    }
    await fs.moveFile(source, destination);
  } else {
    // Same native downloader as ModelStore, with a private destination
    // instead of a library entry or a notification permission prompt.
    const {downloadId} = await downloads.startDownload(
      urls.modelDownloadFile(
        hfModelId,
        filename.split('/').map(encodeURIComponent).join('/'),
      ),
      {destination, sha256, networkType: 'WIFI', progressInterval: 1000},
    );
    const deadline = Date.now() + 60 * 60 * 1000;
    while (!(await fs.exists(destination))) {
      await wait(1500);
      const job = (await downloads.getActiveDownloads()).find(
        j => j.id === downloadId,
      );
      if (
        (!job || job.status === 'FAILED' || Date.now() >= deadline) &&
        !(await fs.exists(destination))
      ) {
        throw new Error('download-stopped');
      }
    }
    // Native may learn a newer hash on a redirect. Require our original pin.
    if ((await fs.hash(destination, 'sha256')) !== sha256) {
      throw new Error('checksum');
    }
  }
  if (
    Number((await fs.stat(destination)).size) !== size ||
    (await fs.readDir(folder)).length !== 1
  ) {
    throw new Error('unexpected-download');
  }
  return destination;
}

async function answer(ctx: LlamaContext, index: number, max: number) {
  const prompt = LONG_ANSWER_PROMPTS[index];
  const draft = localChatParams(prompt, undefined, settings.n_ctx, undefined);
  const template = (await ctx.getFormattedChat(
    draft.messages ?? [],
    undefined,
    {
      jinja: true,
      enable_thinking: draft.enable_thinking,
      reasoning_format: 'auto',
    },
  )) as JinjaFormattedChatResult;
  const promptTokens = (await ctx.tokenize(template.prompt)).tokens.length;
  const params = localChatParams(
    prompt,
    undefined,
    settings.n_ctx,
    promptTokens,
  );
  const native = new LocalCompletionEngine(ctx);
  const mayThink = !!(
    template.thinking_start_tag || template.thinking_forced_open
  );
  const cap = mayThink ? max : 2400;
  const stop = () => native.stopCompletion();
  const start = Date.now();
  let last = start;
  let limit = false;
  let stalled = false;
  let answerText = '';
  let reasoning = '';
  // Cap total native tokens, including thinking. Stream fields are snapshots.
  const engine = localChatEngine(
    {
      completion: (request, notify) =>
        native.completion(
          {
            ...request,
            n_predict: cap,
          },
          data => {
            if (data.token) {
              last = Date.now();
            }
            notify?.(data);
          },
        ),
      stopCompletion: stop,
    },
    {
      signal: new AbortController().signal,
      mayThink,
      template,
      tokenizer: ctx,
      room: settings.n_ctx - promptTokens,
    },
  );
  const watchdog = setInterval(() => {
    if (!stalled && Date.now() - last >= 120000) {
      stalled = true;
      stopQuietly(stop);
    }
  }, 1000);
  try {
    const result = await engine.completion(params, data => {
      if (limit || stalled) {
        return;
      }
      reasoning = data.reasoning_content ?? reasoning;
      answerText = data.content ?? answerText;
      if (
        answerText.length >= 6000 &&
        Array.from(visibleText(answerText)).length >= 6000
      ) {
        limit = true;
        stopQuietly(stop);
      }
    });
    if (result.tool_calls?.length || result.context_full || result.truncated) {
      throw new Error('incomplete-answer');
    }
    const text = Array.from(
      visibleText(limit ? answerText : (result.content ?? answerText)),
    ).slice(0, 6000);
    // Prompt evaluation can emit a token that the timing counter excludes.
    const tokenLimit =
      !result.interrupted && result.stopped_limit ? cap : undefined;
    const ended =
      !result.interrupted && (result.stopped_eos || result.stopped_word);
    return {
      prompt: PROMPT_IDS[index],
      chars: text.length,
      tokenLimit,
      unique5: unique5(text.join('')),
      tokensPerSecond: result.timings?.predicted_per_second,
      seconds: (Date.now() - start) / 1000,
      promptTokens,
      thinkingTokens: reasoning
        ? (await ctx.tokenize(reasoning)).tokens.length
        : 0,
      stop: stalled
        ? 'stalled'
        : limit || tokenLimit
          ? 'limit'
          : ended
            ? 'model_end'
            : 'error',
    };
  } finally {
    clearInterval(watchdog);
  }
}

export async function runLongAnswer(
  config: BenchConfig,
  onTurn?: (count: number) => void,
) {
  const {runId, maxTokens, prompts} = config;
  if (
    running ||
    typeof runId !== 'string' ||
    !/^[a-zA-Z0-9-]{1,80}$/.test(runId) ||
    !dir
  ) {
    throw new Error('invalid-run');
  }
  const path = `${dir}/benchmark-report-${runId}.json`;
  const runs: Awaited<ReturnType<typeof answer>>[] = [];
  const report: Record<string, unknown> = {runId, runs, cleanup: false};
  const save = () => fs.writeFile(path, JSON.stringify(report), 'utf8');
  let phase = 'config';
  let entered = false;
  let ctx: LlamaContext | undefined;
  running = true;
  try {
    const model = config.models[0];
    const file = model?.quants?.[0];
    const pin = models.find(m => m.id === model?.id && !m.excluded);
    if (
      !pin ||
      config.mode !== 'long_answer' ||
      config.models.length !== 1 ||
      model.quants.length !== 1 ||
      model.hfModelId !== pin.hfModelId ||
      file.filename !== pin.filename ||
      file.sha256 !== pin.sha256 ||
      file.size !== pin.size ||
      file.quant !== pin.quant ||
      config.backends?.length !== 1 ||
      config.backends[0] !== 'cpu' ||
      (maxTokens !== 2400 && maxTokens !== 3200) ||
      config.stopAtChars !== 6000 ||
      JSON.stringify(prompts) !== JSON.stringify(LONG_ANSWER_PROMPTS)
    ) {
      throw new Error('invalid-config');
    }
    const {id, hfModelId, filename, size, sha256} = pin;
    Object.assign(report, {id, hfModelId, filename, size, sha256});
    onTurn?.(0);
    await save();
    phase = 'download';
    await modelStore.enterBenchmarkMode();
    entered = true;
    const target = await stage(pin, config);
    phase = 'load';
    const start = Date.now();
    ctx = await initLlama({
      ...DEFAULT_BENCH_BASE_PARAMS,
      ...settings,
      devices: ['CPU'],
      model: target,
    });
    report.load = {...settings, seconds: (Date.now() - start) / 1000};
    await save();
    phase = 'answer';
    for (let i = 0; i < 3; i++) {
      if (i) {
        await wait(60000);
      }
      const row = await answer(ctx, i, maxTokens);
      runs.push(row);
      onTurn?.(runs.length);
      await save();
      if (row.stop === 'error' || row.stop === 'stalled') {
        throw new Error(row.stop);
      }
    }
    phase = 'complete';
  } catch {
    // Keep error text and all generated text off disk.
  } finally {
    try {
      if (ctx) {
        await ctx.release();
        await NativeHardwareInfo.purgeNativeAllocator().catch(() => undefined);
      }
      if (entered) {
        await clearOwned();
        report.cleanup = true;
      }
    } catch {
      phase = 'cleanup';
    } finally {
      running = false;
      if (entered) {
        modelStore.exitBenchmarkMode();
      }
      report.outcome = phase === 'complete' ? 'complete' : 'error:' + phase;
      await save();
    }
  }
  if (phase !== 'complete') {
    throw new Error(String(report.outcome));
  }
}

export async function runHeadless(runId: string) {
  try {
    const config = JSON.parse(
      await fs.readFile(`${dir}/bench-config.json`, 'utf8'),
    );
    if (config.runId === runId) {
      await runLongAnswer(config);
    }
  } catch {
    // Missing config or mismatched run ID must never trigger a stale test.
  }
}
