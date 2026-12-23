import {
  estimateModelFileSize,
  getModelFileTotalSize,
  isModelFileSizeComplete,
} from '../hf';
import {evaluatePreDownloadFit} from '../preDownloadFit';
import type {ModelFile} from '../types';

const GB = 1024 ** 3;

const part = (shard: number, size?: number): ModelFile => ({
  rfilename: `Model-Q4_K_M-0000${shard}-of-00003.gguf`,
  ...(size === undefined ? {} : {size}),
});

const split = (...parts: ModelFile[]): ModelFile => ({
  rfilename: 'Model-Q4_K_M-00001-of-00003.gguf',
  splitParts: parts,
});

describe('split GGUF size', () => {
  it('estimates an unknown part as the largest known part (#295)', () => {
    const file = split(part(1, 10 * GB), part(2), part(3, 4 * GB));
    expect(estimateModelFileSize(file)).toBe(24 * GB);
    expect(estimateModelFileSize(split(part(1), part(2)))).toBeUndefined();
    const whole = split(part(1, 10 * GB), part(2, 10 * GB), part(3, 4 * GB));
    expect(estimateModelFileSize(whole)).toBe(24 * GB);
  });

  it('gives no estimate when only the smaller last part has a size (#295)', () => {
    // Really 10 + 10 + 4 GB: 3 times the last part would say 12 GB.
    const file = split(part(1), part(2), part(3, 4 * GB));
    expect(estimateModelFileSize(file)).toBeUndefined();
    expect(getModelFileTotalSize(file)).toBe(4 * GB);
    // Any part before the last has the full size, so it is enough.
    const middle = split(part(1), part(2, 10 * GB), part(3));
    expect(estimateModelFileSize(middle)).toBe(30 * GB);
  });

  it('sums every part and calls the size complete when all are known', () => {
    const file = split(part(1, 10 * GB), part(2, 10 * GB), part(3, 10 * GB));
    expect(getModelFileTotalSize(file)).toBe(30 * GB);
    expect(isModelFileSizeComplete(file)).toBe(true);
  });

  it('calls the size incomplete when a part has no size', () => {
    const file = split(part(1, 10 * GB), part(2, 10 * GB), part(3));
    // The known parts stay a lower bound for storage checks.
    expect(getModelFileTotalSize(file)).toBe(20 * GB);
    expect(isModelFileSizeComplete(file)).toBe(false);
  });

  it('treats a single file by its own size', () => {
    expect(isModelFileSizeComplete({rfilename: 'a.gguf', size: GB})).toBe(true);
    expect(isModelFileSizeComplete({rfilename: 'a.gguf'})).toBe(false);
  });

  it('never calls a split with an unknown part size a fit', () => {
    const file = split(part(1, 2 * GB), part(2, 2 * GB), part(3));
    const fit = evaluatePreDownloadFit(
      file,
      {siblings: [], specs: undefined} as never,
      {deviceMemoryBytes: 12 * GB, availableBytes: 8 * GB},
    );
    expect(fit.kind).toBe('unknown');
  });

  it('still checks the fit of a split with every part size known', () => {
    const file = split(part(1, GB), part(2, GB), part(3, GB));
    const fit = evaluatePreDownloadFit(
      file,
      {siblings: [], specs: undefined} as never,
      {deviceMemoryBytes: 12 * GB, availableBytes: 8 * GB},
    );
    expect(fit.kind).not.toBe('unknown');
    expect(fit.weightsBytes).toBe(3 * GB);
  });
});
