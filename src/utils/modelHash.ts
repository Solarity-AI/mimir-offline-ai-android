import {ModelOrigin, type Model} from './types';

const SHA256_HEX = /^[0-9a-f]{64}$/;

const normalizeSha256 = (value: string | undefined): string | undefined => {
  const hex = value
    ?.trim()
    .toLowerCase()
    .replace(/^sha256:/, '');
  return hex && SHA256_HEX.test(hex) ? hex : undefined;
};

/**
 * The model file's SHA-256 when Hugging Face listed it: `lfs.oid` is the LFS
 * SHA-256 (the top-level `oid` is a git SHA-1, never used). Undefined when unknown.
 */
export const expectedModelSha256 = (model: Model): string | undefined =>
  normalizeSha256(model.hfModelFile?.lfs?.oid);

/** The model file behind an answer, kept in the metadata of the answer. */
export type AnswerModelFile = {
  filename?: string;
  sha256?: string;
  /**
   * `file`: calculated from the file on the phone. `listing`: the hash Hugging
   * Face listed for it; an unpinned download can have accepted a newer file.
   */
  sha256From?: 'file' | 'listing';
};

/**
 * Undefined for a remote model: its file is on another computer. A file with
 * no known hash keeps its name only, since hashing it takes too long here.
 */
export const answerModelFile = (
  model: Model | undefined,
): AnswerModelFile | undefined => {
  if (!model || model.origin === ModelOrigin.REMOTE) {
    return undefined;
  }
  const measured = normalizeSha256(model.hash);
  const sha256 = measured ?? expectedModelSha256(model);
  return {
    filename: model.filename,
    ...(sha256 && {sha256, sha256From: measured ? 'file' : 'listing'}),
  };
};
