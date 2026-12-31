import type {CompletionTimings} from '../../utils/completionTypes';
import {finiteNumber} from '../../utils/finite';

import type {BackendId} from './types';

// How each model did on this phone, 1 entry per model and load settings, newest
// load last. ModelStore keeps the list in its own saved state. Numbers only:
// nothing here comes from a chat, and nothing leaves the phone.

export interface LoadSettings {
  backend: BackendId;
  nGpuLayers: number;
  nCtx: number;
  /** Missing when the engine picked its own number. */
  nThreads?: number;
}

export interface LoadStats extends LoadSettings {
  modelId: string;
  /** Duration of the last load, in milliseconds. */
  loadMs: number;
  /** Average speed of the measured answers; missing before the 1st. */
  tokensPerSecond?: number;
  /** Number of measured answers. */
  answers: number;
}

/** Oldest entries beyond this are dropped so the list stays small. */
export const LOAD_STATS_MAX_ENTRIES = 100;

/** A shorter answer says more about its start than about the speed. */
export const MIN_ANSWER_TOKENS = 16;

/** Later answers weigh at least 1 in 20, so an old average can still move. */
const AVERAGE_WINDOW = 20;

const sameSlot = (a: LoadStats, b: LoadSettings & {modelId: string}) =>
  a.modelId === b.modelId &&
  a.backend === b.backend &&
  a.nGpuLayers === b.nGpuLayers &&
  a.nCtx === b.nCtx &&
  a.nThreads === b.nThreads;

/** The last load of a model on this phone. */
export const latestLoadStats = (
  stats: readonly LoadStats[],
  modelId: string,
): LoadStats | undefined =>
  stats.reduce<LoadStats | undefined>(
    (last, entry) => (entry.modelId === modelId ? entry : last),
    undefined,
  );

/** Add a finished load; the same settings keep their average speed. */
export function withLoad(
  stats: readonly LoadStats[],
  load: LoadSettings & {modelId: string; loadMs: number},
): LoadStats[] {
  const before = stats.find(entry => sameSlot(entry, load));
  return [
    ...stats.filter(entry => entry !== before),
    {
      ...load,
      tokensPerSecond: before?.tokensPerSecond,
      answers: before?.answers ?? 0,
    },
  ].slice(-LOAD_STATS_MAX_ENTRIES);
}

/** Add an answer's speed to the settings the model last loaded with. */
export function withAnswer(
  stats: readonly LoadStats[],
  modelId: string,
  timings: CompletionTimings | undefined,
): LoadStats[] {
  const speed = finiteNumber(timings?.predicted_per_second);
  const tokens = finiteNumber(timings?.predicted_n) ?? 0;
  const entry = latestLoadStats(stats, modelId);
  if (!entry || !speed || speed < 0 || tokens < MIN_ANSWER_TOKENS) {
    return [...stats];
  }
  const answers = entry.answers + 1;
  const average = entry.tokensPerSecond ?? speed;
  const next = {
    ...entry,
    answers,
    tokensPerSecond:
      average + (speed - average) / Math.min(answers, AVERAGE_WINDOW),
  };
  return stats.map(other => (other === entry ? next : other));
}
