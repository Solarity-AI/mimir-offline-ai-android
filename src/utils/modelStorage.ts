/** Mirrors DownloadChecks.requiredFreeBytes, including rounding up to 1 byte. */
export const requiredStorageBytes = (remaining: number): number =>
  Number.isSafeInteger(remaining) && remaining >= 0
    ? remaining + Math.ceil(remaining / 20) + 500 * 1024 ** 2
    : Infinity;

export const canFitInStorage = (size: number, freeBytes?: number): boolean =>
  size > 0 &&
  typeof freeBytes === 'number' &&
  Number.isFinite(freeBytes) &&
  freeBytes >= requiredStorageBytes(size);

export const MAX_FILE_BYTES = {
  'small-light': 0.9e9,
  small: 1.3e9,
  medium: 3.5e9,
  large: 5.9e9,
} as const;
