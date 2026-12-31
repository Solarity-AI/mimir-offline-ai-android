import {t} from '../locales';
import type {Translations} from '../locales/types';

import {formatBytes, formatNumber} from './formatters';
import type {BenchmarkResult} from './types';

export interface BenchmarkDevice {
  brand: string;
  model: string;
  systemName: string;
  systemVersion: string;
  chipset?: string | null;
}

export const formatBenchmarkDuration = (ms: number): string => {
  if (ms < 1000) {
    return `${ms}ms`;
  }
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes > 0 ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
};

export const benchmarkModelLine = (
  result: BenchmarkResult,
  l10n: Translations,
): string =>
  `${formatBytes(result.modelSize)} • ${formatNumber(
    result.modelNParams,
    2,
    true,
    false,
  )} ${l10n.benchmark.benchmarkResultCard.modelMeta.params}`;

export const benchmarkConfigLine = (
  {config}: BenchmarkResult,
  l10n: Translations,
): string =>
  t(l10n.benchmark.benchmarkResultCard.config.format, {
    pp: config.pp.toString(),
    tg: config.tg.toString(),
    pl: config.pl.toString(),
    nr: config.nr.toString(),
  });

/** The settings the model ran with, 1 string per line; empty when unknown. */
export const benchmarkSettingsLines = (
  {initSettings}: BenchmarkResult,
  l10n: Translations,
): string[] => {
  if (!initSettings) {
    return [];
  }
  const labels = l10n.benchmark.benchmarkResultCard.modelSettings;
  const devices = 'devices' in initSettings ? initSettings.devices : undefined;
  // Old results hold the boolean flash_attn, newer ones flash_attn_type.
  const flashAttention =
    ('flash_attn_type' in initSettings
      ? initSettings.flash_attn_type
      : undefined) ?? (initSettings.flash_attn ? 'on' : 'off');

  return [
    [
      t(labels.context, {context: (initSettings.n_ctx || 0).toString()}),
      t(labels.batch, {batch: (initSettings.n_batch || 0).toString()}),
      t(labels.ubatch, {ubatch: (initSettings.n_ubatch || 0).toString()}),
    ],
    [
      t(labels.cpuThreads, {threads: (initSettings.n_threads || 0).toString()}),
      t(labels.gpuLayers, {
        layers: (initSettings.n_gpu_layers || 0).toString(),
      }),
      ...(devices?.length
        ? [t(labels.device, {device: devices.join(', ')})]
        : []),
    ],
    [
      flashAttention === 'off'
        ? labels.flashAttentionDisabled
        : labels.flashAttentionEnabled,
      t(labels.cacheTypes, {
        cacheK: (initSettings.cache_type_k || 'unknown').toString(),
        cacheV: (initSettings.cache_type_v || 'unknown').toString(),
      }),
    ],
  ].map(parts => parts.join(' • '));
};

/** 1 benchmark result as plain text, for a device report. */
export const formatBenchmarkResultText = (
  result: BenchmarkResult,
  device: BenchmarkDevice,
  l10n: Translations,
): string => {
  const {config, modelSettings, results} = l10n.benchmark.benchmarkResultCard;
  const speed = (value: number | undefined) =>
    `${value?.toFixed(2) ?? '-'} ${results.tokensPerSecond}`;
  // Only the name: a path can hold folders of the phone.
  const file = (result.rfilename || result.filename)?.split(/[\\/]/).pop();
  const settings = benchmarkSettingsLines(result, l10n);
  const memory = result.peakMemoryUsage;

  return [
    `Mimir • ${l10n.benchmark.title}`,
    result.modelName,
    file && file !== result.modelName ? file : null,
    benchmarkModelLine(result, l10n),
    '',
    `${results.promptProcessing}: ${speed(result.ppAvg)}`,
    `${results.tokenGeneration}: ${speed(result.tgAvg)}`,
    result.wallTimeMs
      ? `${results.totalTime}: ${formatBenchmarkDuration(result.wallTimeMs)}`
      : null,
    memory
      ? `${results.peakMemory}: ${memory.percentage.toFixed(1)}% (${formatBytes(
          memory.used,
          0,
        )} / ${formatBytes(memory.total, 0)})`
      : null,
    '',
    `${config.title}: ${benchmarkConfigLine(result, l10n)}`,
    ...(settings.length ? [`${modelSettings.title}:`, ...settings] : []),
    '',
    t(l10n.benchmark.deviceInfoCard.deviceSummary, {
      brand: device.brand,
      model: device.model,
      systemName: device.systemName,
      systemVersion: device.systemVersion,
    }),
    device.chipset
      ? `${l10n.benchmark.deviceInfoCard.fields.chipset}: ${device.chipset}`
      : null,
    result.timestamp,
  ]
    .filter(line => line !== null)
    .join('\n');
};
