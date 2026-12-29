/**
 * Offline 6-answer problem report builder for model-loading failures.
 *
 * Builds the owner's 6 questions (What, How, Why, Where, When, Who) solely from
 * the app's own observed facts so the user can inspect and copy the report.
 * Sends nothing anywhere.
 */

import {formatBytes} from './formatters';
import type {ModelLoadActor, ModelLoadDiagnosis} from './modelLoadErrors';

export interface ModelLoadReportFacts {
  screen: string;
  modelName?: string;
  filename?: string;
  modelSizeBytes?: number;
  phoneModel?: string;
  osName?: string;
  osVersion?: string;
  totalMemoryBytes?: number;
  appVersion?: string;
  occurredAt?: Date | string | number;
  diagnosis: ModelLoadDiagnosis;
  contextParams?: Record<string, unknown>;
}

export interface ModelLoadReport {
  what: string;
  how: string;
  why: string;
  where: string;
  when: string;
  who: ModelLoadActor;
  plainMessage: string;
  rawEngineError: string;
  contextParamsSummary?: string;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** Formats a timestamp in 24-hour local time (`YYYY-MM-DD HH:mm`). */
export function formatLocalReportTime(input?: Date | string | number): string {
  const date =
    input instanceof Date
      ? input
      : input !== undefined
        ? new Date(input)
        : new Date();
  if (Number.isNaN(date.getTime())) {
    return 'unknown time';
  }
  const yyyy = date.getFullYear();
  const mm = pad2(date.getMonth() + 1);
  const dd = pad2(date.getDate());
  const hh = pad2(date.getHours());
  const min = pad2(date.getMinutes());
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

const basenameOnly = (name?: string): string | undefined => {
  if (!name) {
    return undefined;
  }
  const trimmed = name.trim();
  if (!trimmed) {
    return undefined;
  }
  // Never leak local absolute paths (e.g. /storage/emulated/0/...) in copied reports.
  if (trimmed.startsWith('/') || /^[A-Za-z]:[\\/]/.test(trimmed)) {
    return trimmed.split(/[\\/]/).pop() || trimmed;
  }
  return trimmed;
};

/**
 * Builds the 6-answer problem report from observed app facts.
 * Pure, deterministic, offline-only.
 */
export function buildModelLoadReport(
  facts: ModelLoadReportFacts,
): ModelLoadReport {
  const safeFile = basenameOnly(facts.filename);
  const label = facts.modelName || safeFile || 'selected model';

  const what = `Model failed to load (${label})`;
  const how = facts.diagnosis.failedStep || 'Native engine model load';
  const why = facts.diagnosis.provenCause || 'not known yet';

  const whereParts: string[] = [];
  if (facts.screen) {
    whereParts.push(`${facts.screen} screen`);
  }
  if (safeFile) {
    const sizeText =
      typeof facts.modelSizeBytes === 'number' && facts.modelSizeBytes > 0
        ? ` (${formatBytes(facts.modelSizeBytes, 2)})`
        : '';
    whereParts.push(`${safeFile}${sizeText}`);
  } else if (
    typeof facts.modelSizeBytes === 'number' &&
    facts.modelSizeBytes > 0
  ) {
    whereParts.push(formatBytes(facts.modelSizeBytes, 2));
  }
  if (facts.phoneModel) {
    whereParts.push(facts.phoneModel);
  }
  if (facts.osName && facts.osVersion) {
    whereParts.push(`${facts.osName} ${facts.osVersion}`);
  } else if (facts.osVersion) {
    whereParts.push(`Android ${facts.osVersion}`);
  }
  if (
    typeof facts.totalMemoryBytes === 'number' &&
    facts.totalMemoryBytes > 0
  ) {
    whereParts.push(`${formatBytes(facts.totalMemoryBytes, 2)} RAM`);
  }
  const where = whereParts.join(' · ') || 'unknown';

  const timeText = formatLocalReportTime(facts.occurredAt);
  const versionText = facts.appVersion ? `Mimir ${facts.appVersion}` : 'Mimir';
  const when = `${timeText} · ${versionText}`;

  const who: ModelLoadActor = facts.diagnosis.who;

  let contextParamsSummary: string | undefined;
  if (facts.contextParams) {
    const p = facts.contextParams;
    const summaryPairs = [
      p.n_ctx !== undefined ? `n_ctx=${p.n_ctx}` : null,
      p.n_batch !== undefined ? `n_batch=${p.n_batch}` : null,
      p.n_threads !== undefined ? `n_threads=${p.n_threads}` : null,
      p.n_gpu_layers !== undefined ? `n_gpu_layers=${p.n_gpu_layers}` : null,
      Array.isArray(p.devices) && p.devices.length > 0
        ? `devices=${p.devices.join(',')}`
        : null,
      p.use_mmap !== undefined ? `use_mmap=${p.use_mmap}` : null,
    ].filter(Boolean);
    if (summaryPairs.length > 0) {
      contextParamsSummary = summaryPairs.join(', ');
    }
  }

  return {
    what,
    how,
    why,
    where,
    when,
    who,
    plainMessage: facts.diagnosis.plainMessage,
    rawEngineError: facts.diagnosis.rawError,
    contextParamsSummary,
  };
}

// Escape only the table cells. Keep the original engine output in the details.
const tableCell = (value: string): string =>
  value
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\r\n?|\n/g, ' ');

/**
 * Formats the 6-answer problem report as plain copyable Markdown text.
 */
export function formatModelLoadReportText(report: ModelLoadReport): string {
  const lines = [
    'Mimir Model Loading Problem Report',
    '',
    '| Question | Answer |',
    '|---|---|',
    `| What | ${tableCell(report.what)} |`,
    `| How | ${tableCell(report.how)} |`,
    `| Why | ${tableCell(report.why)} |`,
    `| Where | ${tableCell(report.where)} |`,
    `| When | ${tableCell(report.when)} |`,
    `| Who | ${tableCell(report.who)} |`,
    '',
    `Summary: ${report.plainMessage}`,
    `Engine error: ${report.rawEngineError}`,
  ];
  if (report.contextParamsSummary) {
    lines.push(`Context parameters: ${report.contextParamsSummary}`);
  }
  return lines.join('\n');
}
