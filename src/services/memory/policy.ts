import type {MemoryFitStatus} from './types';

/**
 * What a model may use judged from total RAM alone: min(60% of RAM,
 * RAM - 1.2 GB), never below 0.
 */
export const totalMemoryLine = (totalBytes: number): number =>
  Math.max(Math.min(totalBytes * 0.6, totalBytes - 1.2e9), 0);

export const classify = (
  needBytes: number,
  {fitBytes, totalBytes}: {fitBytes: number; totalBytes: number},
): MemoryFitStatus => {
  if (needBytes <= fitBytes) {
    return 'fits';
  }
  return totalBytes > 0 && needBytes <= totalBytes ? 'tight' : 'wont_fit';
};
