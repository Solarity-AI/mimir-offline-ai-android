import {modelsList} from '../../../jest/fixtures/models';
import {answerModelFile} from '../modelHash';
import {ModelOrigin, type Model} from '../types';

const LISTED = 'a'.repeat(64);
const MEASURED = 'b'.repeat(64);

const model = (changes: Partial<Model>): Model => ({
  ...modelsList[0],
  origin: ModelOrigin.HF,
  filename: 'tiny-q4.gguf',
  hash: undefined,
  hfModelFile: {
    rfilename: 'tiny-q4.gguf',
    lfs: {oid: LISTED, size: 1, pointerSize: 1},
  },
  ...changes,
});

describe('answerModelFile', () => {
  it('names the hash that Hugging Face listed as such', () => {
    expect(answerModelFile(model({}))).toEqual({
      filename: 'tiny-q4.gguf',
      sha256: LISTED,
      sha256From: 'listing',
    });
  });

  it('prefers the hash calculated from the file', () => {
    expect(answerModelFile(model({hash: MEASURED.toUpperCase()}))).toEqual({
      filename: 'tiny-q4.gguf',
      sha256: MEASURED,
      sha256From: 'file',
    });
  });

  it('keeps only the name of a file without a usable hash', () => {
    expect(
      answerModelFile(
        model({
          origin: ModelOrigin.LOCAL,
          hash: 'not-a-hash',
          hfModelFile: undefined,
        }),
      ),
    ).toEqual({filename: 'tiny-q4.gguf'});
  });

  it('records nothing for a remote model or without a model', () => {
    expect(answerModelFile(model({origin: ModelOrigin.REMOTE}))).toBe(
      undefined,
    );
    expect(answerModelFile(undefined)).toBeUndefined();
  });
});
