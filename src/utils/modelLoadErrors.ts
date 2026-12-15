/**
 * Plain-language model-loading error classifier.
 *
 * Maps any model-loading failure into:
 * - 1 plain sentence explaining why it failed and the next step
 * - the cause the app can prove (or literally "not known yet")
 * - the exact step that failed ("How") and responsible subsystem ("Who")
 * - the engine's own verbatim error string for the detail view.
 */

import {formatBytes} from './formatters';
import {classifyGGUFModel, GGUFClassification} from './ggufClassification';
import type {Model} from './types';

export type ModelLoadFailureCategory =
  | 'not_chat_model'
  | 'too_big'
  | 'broken_download'
  | 'unsupported_format'
  | 'unknown';

export type ModelLoadActor = 'download' | 'loader' | 'engine';

export interface ModelLoadDiagnosis {
  category: ModelLoadFailureCategory;
  /** 1 plain sentence explaining why it failed and the next step. */
  plainMessage: string;
  /** The proven cause, or "not known yet" when no specific cause can be proven. */
  provenCause: string;
  /** The step that failed (for the 6-answer report's "How" row). */
  failedStep: string;
  /** Which app part failed: download, loader, or engine. */
  who: ModelLoadActor;
  /** Verbatim error message from the engine or loader. */
  rawError: string;
}

export interface DiagnoseModelLoadInput {
  error: unknown;
  model?: Partial<Model>;
  classification?: GGUFClassification;
  memoryRejectedReason?: string;
  fileExists?: boolean;
  fileIntegrityError?: string | null;
  deviceMemoryBytes?: number;
  stage?: ModelLoadActor;
  failedStep?: string;
}

const extractRawError = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message || error.name || 'Failed to load model';
  }
  if (typeof error === 'string') {
    return error;
  }
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as {message: unknown}).message);
  }
  return 'Failed to load model';
};

const OOM_PATTERN =
  /out of memory|\boom\b|cannot allocate|failed to allocate|not enough memory|insufficient memory|memory budget|exceeds.*memory|bad_alloc|\benomem\b|model loading refused/i;

const BROKEN_FILE_PATTERN =
  /not a gguf|bad magic|truncated|unexpected eof|\beof\b|corrupt|checksum|sha-?256|size mismatch|no such file|failed to open|cannot open|file not found|\benoent\b|incomplete|read error|model path is undefined/i;

const UNSUPPORTED_FORMAT_PATTERN =
  /unknown model architecture|unsupported.*arch|unsupported.*gguf|unsupported.*version|unsupported.*quant|unknown tensor type|invalid gguf|unsupported format|missing required tensor/i;

const plainSentenceForNonChat = (
  classification: GGUFClassification,
): string => {
  switch (classification.role) {
    case 'projector':
      return 'This file is an image projector, not a chat model — download the main chat model from the same repository instead.';
    case 'draft':
      return 'This file is a speed-up draft helper, not a chat model — choose a full chat model that fits your phone instead.';
    case 'shard':
      return 'This file is only 1 part of a split model and cannot load alone — download all parts or choose a smaller single-file model.';
    default:
      return 'This file is a model helper, not a chat model — choose a standalone chat model instead.';
  }
};

export function diagnoseModelLoadError(
  input: DiagnoseModelLoadInput,
): ModelLoadDiagnosis {
  const rawError = extractRawError(input.error);
  const classification =
    input.classification ??
    (input.model ? classifyGGUFModel(input.model) : undefined);

  // 1. Not a chat model (draft, projector, imatrix/engram helper, or secondary shard).
  if (classification && !classification.isStandaloneChat) {
    return {
      category: 'not_chat_model',
      plainMessage: plainSentenceForNonChat(classification),
      provenCause: classification.reason,
      failedStep: input.failedStep || 'Pre-load GGUF model check',
      who: 'loader',
      rawError,
    };
  }

  // 2. Too big for this phone's memory.
  if (
    input.memoryRejectedReason ||
    OOM_PATTERN.test(rawError) ||
    (typeof input.model?.size === 'number' &&
      input.model.size > 0 &&
      typeof input.deviceMemoryBytes === 'number' &&
      input.deviceMemoryBytes > 0 &&
      input.model.size >= input.deviceMemoryBytes)
  ) {
    const provenCause =
      input.memoryRejectedReason ||
      (typeof input.model?.size === 'number' &&
      typeof input.deviceMemoryBytes === 'number' &&
      input.model.size >= input.deviceMemoryBytes
        ? `Model size (${formatBytes(input.model.size, 2)}) exceeds phone memory (${formatBytes(input.deviceMemoryBytes, 2)}).`
        : 'The engine ran out of memory while loading this model.');

    return {
      category: 'too_big',
      plainMessage:
        "This model is too big for this phone's memory — pick a smaller model or lower the context size in Settings.",
      provenCause,
      failedStep:
        input.failedStep ||
        (input.memoryRejectedReason
          ? 'Memory planner pre-load check'
          : 'Native engine model load'),
      who: input.memoryRejectedReason ? 'loader' : (input.stage ?? 'engine'),
      rawError,
    };
  }

  // 3. Broken, missing, or incomplete download.
  if (
    input.fileExists === false ||
    Boolean(input.fileIntegrityError) ||
    BROKEN_FILE_PATTERN.test(rawError)
  ) {
    const provenCause =
      input.fileIntegrityError ||
      (input.fileExists === false
        ? 'The model file is missing from phone storage.'
        : 'The downloaded GGUF file is incomplete, unreadable, or corrupt.');

    return {
      category: 'broken_download',
      plainMessage:
        'This model file is broken or incomplete — delete it and download it again.',
      provenCause,
      failedStep: input.failedStep || 'Downloaded file verification',
      who: 'download',
      rawError,
    };
  }

  // 4. Unsupported format or unknown architecture in this engine version.
  if (UNSUPPORTED_FORMAT_PATTERN.test(rawError)) {
    return {
      category: 'unsupported_format',
      plainMessage:
        'This model format is not supported by this version of Mimir — try another GGUF model or update Mimir.',
      provenCause: rawError,
      failedStep: input.failedStep || 'Native engine model load',
      who: 'engine',
      rawError,
    };
  }

  // 5. Cause could not be proven from available facts.
  return {
    category: 'unknown',
    plainMessage:
      'Mimir could not load this model — open details to inspect the error or try a smaller model.',
    provenCause: 'not known yet',
    failedStep: input.failedStep || 'Native engine model load',
    who: input.stage ?? 'engine',
    rawError,
  };
}
