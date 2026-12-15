import {Model, ModelOrigin} from '../../utils/types';
import {detectQuantizationType} from '../../utils/deviceSelection';

/**
 * The `<file>.json` written next to each model in the visible folder, so a copy
 * kept on a PC keeps its identity and re-imports cleanly. Never holds a token.
 */
export interface ModelSidecar {
  format: 'mimir-model-sidecar';
  version: 1;
  /** File name of the model next to this sidecar. */
  file: string;
  /** Hugging Face repo as author/repo, when known. */
  sourceRepo?: string;
  origin: string;
  quant?: string;
  sizeBytes: number;
  /** Lowercase hex SHA-256, when known. */
  sha256?: string;
  downloadedAt: string;
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

const sourceRepoOf = (model: Model): string | undefined => {
  if (model.origin === ModelOrigin.LOCAL || model.isLocal) {
    return undefined;
  }
  if (model.author && model.repo) {
    return `${model.author}/${model.repo}`;
  }
  // HF ids are "<author>/<repo>/<file>".
  const parts = model.id.split('/');
  return parts.length >= 3 ? `${parts[0]}/${parts[1]}` : undefined;
};

export const buildSidecar = (
  model: Model,
  fileName: string,
  sizeBytes: number,
  sha256: string | undefined,
  now: Date = new Date(),
): ModelSidecar => {
  const hash = sha256?.trim().toLowerCase();
  const sidecar: ModelSidecar = {
    format: 'mimir-model-sidecar',
    version: 1,
    file: fileName,
    origin: model.origin ?? ModelOrigin.LOCAL,
    sizeBytes,
    downloadedAt: now.toISOString(),
  };
  const repo = sourceRepoOf(model);
  if (repo) {
    sidecar.sourceRepo = repo;
  }
  const quant = detectQuantizationType(fileName);
  if (quant) {
    sidecar.quant = quant.toUpperCase();
  }
  if (hash && SHA256_HEX.test(hash)) {
    sidecar.sha256 = hash;
  }
  return sidecar;
};

export const serializeSidecar = (sidecar: ModelSidecar): string =>
  `${JSON.stringify(sidecar, null, 2)}\n`;
