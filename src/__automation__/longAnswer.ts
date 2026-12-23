// Reachable only in an E2E bundle. Both the screen and the shell-only
// foreground service run the same 3 fresh turns, without a chat database.
// catalogCheck.ts shares the staging, the load, the reply and the cleanup.
import * as fs from '@dr.pogodin/react-native-fs';
import {
  initLlama,
  type JinjaFormattedChatResult,
  type LlamaContext,
  type RNLlamaMessagePart,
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
import {makerSamplers} from '../utils/makerSampling';
import type {ModelSampler} from '../utils/modelKinds';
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
// The first token of a media turn comes after the picture, sound or clip is
// read on the processor, which can take minutes on a slow phone.
const MEDIA_READ_MS = 8 * 60 * 1000;
let running = false;

/** 1 pinned file on Hugging Face. */
export type PinnedFile = {
  hfModelId: string;
  filename: string;
  size: number;
  sha256: string;
  /** The commit of the repo that holds the file. The newest one without it. */
  revision?: string;
};

/** 1 small file the computer placed for this run. */
export type PushedFile = {path: string; size: number; sha256: string};

/** The types of llama.rn 0.13.0-rc.11 do not name `video_url` yet. */
export type MediaPart = RNLlamaMessagePart & {video_url?: {url: string}};

async function isPinned(
  path: string,
  {size, sha256}: Pick<PinnedFile, 'size' | 'sha256'>,
) {
  const stat = await fs.stat(path);
  return (
    stat.isFile() &&
    Number(stat.size) === size &&
    (await fs.hash(path, 'sha256')) === sha256
  );
}

// Only the E2E app writes the private marker. Never touch unmarked files or
// the normal ModelStore destination, which can be shared with production.
async function clearOwned() {
  if (await fs.exists(owner)) {
    // 1 hash per line: the chat file, then its projector when it has one.
    const hashes = (await fs.readFile(owner, 'utf8')).split('\n');
    if (!hashes.every(hash => /^[a-f0-9]{64}$/.test(hash))) {
      throw new Error('bad-marker');
    }
    const targets = hashes.map(hash => `${folder}/${hash}.gguf`);
    for (const job of await downloads.getActiveDownloads()) {
      if (targets.includes(job.destination)) {
        await downloads.cancelDownload(job.id);
      }
    }
    for (const file of targets.flatMap(target => [target, target + '.part'])) {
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

// Marks every file as owned before the first one arrives, so a stopped run
// leaves nothing behind that the next one cannot remove.
async function stage(files: readonly PinnedFile[], config: ProofConfig) {
  await fs.mkdir(folder);
  await clearOwned();
  await fs.writeFile(owner, files.map(f => f.sha256).join('\n'), 'utf8');
  const paths: string[] = [];
  for (const [i, file] of files.entries()) {
    const name = `bench-source-${config.runId}${i ? '-projector' : ''}.gguf`;
    paths.push(
      await place(file, config.preseeded === true ? `${dir}/${name}` : null),
    );
  }
  if ((await fs.readDir(folder)).length !== files.length) {
    throw new Error('unexpected-download');
  }
  return paths;
}

async function place(file: PinnedFile, source: string | null) {
  const {size, sha256, hfModelId, filename, revision} = file;
  const destination = `${folder}/${sha256}.gguf`;
  if (source) {
    if (!(await isPinned(source, file))) {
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
        revision,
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
  if (Number((await fs.stat(destination)).size) !== size) {
    throw new Error('unexpected-download');
  }
  return destination;
}

export type Ask = {
  prompt: string;
  /** Sent with the prompt: 1 picture, sound or clip, and the word it holds. */
  media?: {part: MediaPart; expect: string};
  /** The catalog entry's. A chat uses its maker's values, so the test does. */
  sampler?: ModelSampler;
  /** Token cap of a model that cannot think, and of one that can. */
  maxTokens: number;
  maxTokensThinking: number;
  stopAtChars: number;
};

/** Whether the text holds the word on its own, in any case. */
const holdsWord = (text: string, word: string) =>
  !!text
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu)
    ?.includes(word.toLowerCase());

/** 1 fresh chat turn. Returns counts only, never the prompt or the answer. */
export async function reply(ctx: LlamaContext, ask: Ask) {
  const {prompt, media, sampler} = ask;
  const {maxTokens, maxTokensThinking, stopAtChars} = ask;
  const turn = (tokens?: number) => {
    const text = {
      ...localChatParams(prompt, undefined, settings.n_ctx, tokens),
      ...makerSamplers(sampler),
    };
    if (!media) {
      return text;
    }
    const content = [{type: 'text', text: prompt}, media.part];
    return {...text, messages: [{role: 'user', content}]};
  };
  const draft = turn();
  const template = (await ctx.getFormattedChat(
    draft.messages ?? [],
    undefined,
    {
      jinja: true,
      enable_thinking: draft.enable_thinking,
      reasoning_format: 'auto',
    },
  )) as JinjaFormattedChatResult;
  const {media_paths} = template;
  // An engine that does not know the part drops the file without an error.
  if (media && media_paths?.length !== 1) {
    throw new Error('media-not-sent');
  }
  // With the file, so that the picture's own tokens count too.
  const promptTokens = (
    await ctx.tokenize(template.prompt, media ? {media_paths} : undefined)
  ).tokens.length;
  const params = turn(promptTokens);
  const native = new LocalCompletionEngine(ctx);
  const mayThink = !!(
    template.thinking_start_tag || template.thinking_forced_open
  );
  const cap = mayThink ? maxTokensThinking : maxTokens;
  const stop = () => native.stopCompletion();
  const start = Date.now();
  let last = media ? start + MEDIA_READ_MS : start;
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
        answerText.length >= stopAtChars &&
        Array.from(visibleText(answerText)).length >= stopAtChars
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
    ).slice(0, stopAtChars);
    // Prompt evaluation can emit a token that the timing counter excludes.
    const tokenLimit =
      !result.interrupted && result.stopped_limit ? cap : undefined;
    const ended =
      !result.interrupted && (result.stopped_eos || result.stopped_word);
    return {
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
      hit: media && holdsWord(text.join(''), media.expect),
    };
  } finally {
    clearInterval(watchdog);
  }
}

export type ProofConfig = Pick<
  BenchConfig,
  'runId' | 'preseeded' | 'models' | 'backends'
>;

/** The catalog entry a config names. Refuses a config with any other pin. */
export function pinnedEntry({models: asked, backends}: ProofConfig) {
  const model = asked[0];
  const file = model?.quants?.[0];
  const pin = models.find(m => m.id === model?.id && !m.excluded);
  if (
    !pin ||
    asked.length !== 1 ||
    model.quants.length !== 1 ||
    model.hfModelId !== pin.hfModelId ||
    file.filename !== pin.filename ||
    file.sha256 !== pin.sha256 ||
    file.size !== pin.size ||
    file.quant !== pin.quant ||
    backends?.length !== 1 ||
    backends[0] !== 'cpu'
  ) {
    throw new Error('invalid-config');
  }
  return pin;
}

/**
 * 1 proof run: checks the config, stages the pinned files, loads the model on
 * the processor and asks. The report is rewritten after each step. The staged
 * and the pushed files are removed whatever happens.
 */
export async function runProof(
  config: ProofConfig,
  rows: Record<string, unknown[]>,
  // Throws on a refused config, else returns the entry and its files.
  check: () => {id: string; files: PinnedFile[]; media?: PushedFile[]},
  ask: (ctx: LlamaContext, save: () => Promise<void>) => Promise<void>,
  // Every path the computer may have used for this run, also a refused one.
  pushed: readonly string[] = [],
) {
  const {runId} = config;
  if (
    running ||
    typeof runId !== 'string' ||
    !/^[a-zA-Z0-9-]{1,80}$/.test(runId) ||
    !dir
  ) {
    throw new Error('invalid-run');
  }
  const path = `${dir}/benchmark-report-${runId}.json`;
  const report: Record<string, unknown> = {runId, ...rows, cleanup: false};
  const save = () => fs.writeFile(path, JSON.stringify(report), 'utf8');
  let phase = 'config';
  let entered = false;
  let ctx: LlamaContext | undefined;
  running = true;
  try {
    const {id, files, media = []} = check();
    const {hfModelId, filename, size, sha256} = files[0];
    Object.assign(report, {id, hfModelId, filename, size, sha256});
    await save();
    phase = 'download';
    await modelStore.enterBenchmarkMode();
    entered = true;
    // Before the download: a wrong file costs seconds, not many GB.
    phase = 'media';
    for (const file of media) {
      if (!(await isPinned(file.path, file))) {
        throw new Error('invalid-media');
      }
    }
    phase = 'download';
    const [target, projector] = await stage(files, config);
    phase = 'load';
    const start = Date.now();
    ctx = await initLlama({
      ...DEFAULT_BENCH_BASE_PARAMS,
      ...settings,
      devices: ['CPU'],
      model: target,
    });
    // The engine turns context shift off here itself; it is off by default.
    if (
      projector &&
      !(await ctx.initMultimodal({
        path: projector,
        use_gpu: false,
        // The app's own default. Keeps every picture well inside n_ctx.
        image_max_tokens: 512,
      }))
    ) {
      throw new Error('projector');
    }
    report.load = {...settings, seconds: (Date.now() - start) / 1000};
    await save();
    phase = 'answer';
    await ask(ctx, save);
    phase = 'complete';
  } catch {
    // Keep error text and all generated text off disk.
  } finally {
    try {
      try {
        if (ctx) {
          await ctx.release();
          await NativeHardwareInfo.purgeNativeAllocator().catch(
            () => undefined,
          );
        }
      } finally {
        for (const file of pushed) {
          if (await fs.exists(file)) {
            await fs.unlink(file);
          }
        }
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

/** Refuses a turn that broke off, after its counts are saved. */
export function requireFinished(row: {stop: string}) {
  if (row.stop === 'error' || row.stop === 'stalled') {
    throw new Error(row.stop);
  }
}

export async function runLongAnswer(
  config: BenchConfig,
  onTurn?: (count: number) => void,
) {
  const {maxTokens, prompts} = config;
  const runs: object[] = [];
  await runProof(
    config,
    {runs},
    () => {
      const pin = pinnedEntry(config);
      if (
        config.mode !== 'long_answer' ||
        (maxTokens !== 2400 && maxTokens !== 3200) ||
        config.stopAtChars !== 6000 ||
        JSON.stringify(prompts) !== JSON.stringify(LONG_ANSWER_PROMPTS)
      ) {
        throw new Error('invalid-config');
      }
      onTurn?.(0);
      return {id: pin.id, files: [pin]};
    },
    async (ctx, save) => {
      const {sampler} = pinnedEntry(config);
      for (let i = 0; i < 3; i++) {
        if (i) {
          await wait(60000);
        }
        const row = await reply(ctx, {
          prompt: LONG_ANSWER_PROMPTS[i],
          sampler,
          maxTokens: 2400,
          maxTokensThinking: maxTokens!,
          stopAtChars: 6000,
        });
        runs.push({prompt: PROMPT_IDS[i], ...row});
        onTurn?.(runs.length);
        await save();
        requireFinished(row);
      }
    },
  );
}

/** The pushed config, when it belongs to the run the adb shell named. */
export async function runNamed<T extends {runId?: string}>(
  runId: string,
  run: (config: T) => Promise<void>,
) {
  try {
    const config = JSON.parse(
      await fs.readFile(`${dir}/bench-config.json`, 'utf8'),
    );
    if (config.runId === runId) {
      await run(config);
    }
  } catch {
    // Missing config or mismatched run ID must never trigger a stale test.
  }
}

export const runHeadless = (runId: string) => runNamed(runId, runLongAnswer);
