import {
  getModelFileTotalSize,
  groupSplitGGUFFiles,
  isModelFileSizeComplete,
  mergeFileDetailsIntoSiblings,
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
  it('sums every part and calls the size complete when all are known', () => {
    const file = split(part(1, 10 * GB), part(2, 10 * GB), part(3, 10 * GB));
    expect(getModelFileTotalSize(file)).toBe(30 * GB);
    expect(isModelFileSizeComplete(file)).toBe(true);
  });

  it.each([1, 2, 3])(
    'keeps the fit unknown when part %i is absent',
    missing => {
      const [file] = groupSplitGGUFFiles(
        [1, 2, 3]
          .filter(shard => shard !== missing)
          .map(shard => part(shard, GB)),
      );
      expect(file.isCompleteSplit).toBe(false);
      expect(getModelFileTotalSize(file)).toBe(2 * GB);
      expect(isModelFileSizeComplete(file)).toBe(false);
      expect(
        evaluatePreDownloadFit(
          file,
          {siblings: [], specs: undefined},
          {deviceMemoryBytes: 12 * GB, availableBytes: 8 * GB},
        ).kind,
      ).toBe('unknown');
    },
  );

  it('does not use a lone shard as the whole model', () => {
    expect(isModelFileSizeComplete(part(1, GB))).toBe(false);
    expect(isModelFileSizeComplete(split(part(1, GB), part(3, GB)))).toBe(
      false,
    );
    expect(
      isModelFileSizeComplete(split(part(1, GB), part(2, GB), part(2, GB))),
    ).toBe(false);
  });

  it('honors an explicit aggregate when a complete listing omits its parts', () => {
    const aggregate = {
      ...part(1, 30 * GB),
      splitCount: 3,
      isCompleteSplit: true,
    };
    expect(isModelFileSizeComplete(aggregate)).toBe(true);
    expect(
      isModelFileSizeComplete({...aggregate, isCompleteSplit: false}),
    ).toBe(false);
  });

  it('counts a repeated part once and keeps its known size', () => {
    const [file] = groupSplitGGUFFiles([
      part(3, GB),
      part(1),
      part(2, GB),
      part(1, GB),
      part(3),
    ]);
    expect(file.splitParts?.map(p => p.rfilename)).toEqual(
      [part(1), part(2), part(3)].map(p => p.rfilename),
    );
    expect(getModelFileTotalSize(file)).toBe(3 * GB);
    expect(isModelFileSizeComplete(file)).toBe(true);
  });

  it('does not join files from case-distinct directories', () => {
    const inDir = (dir: string, shard: number) => ({
      rfilename: dir + '/' + part(shard).rfilename,
      size: GB,
    });
    const files = groupSplitGGUFFiles([
      inDir('A', 1),
      inDir('a', 2),
      inDir('A', 3),
    ]);
    expect(files).toHaveLength(2);
    expect(files.map(isModelFileSizeComplete)).toEqual([false, false]);
  });

  it('can assess the fit once file details supply a missing shard', () => {
    const partial = groupSplitGGUFFiles([part(3, GB), part(1, GB)]);
    const [file] = mergeFileDetailsIntoSiblings('owner/model', partial, [
      {type: 'file', oid: 'part-2', size: GB, path: part(2).rfilename},
    ]);
    expect(file.isCompleteSplit).toBe(true);
    expect(isModelFileSizeComplete(file)).toBe(true);
    expect(getModelFileTotalSize(file)).toBe(3 * GB);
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
