/** Free space a download leaves, and below which a model load asks first. */
export const STORAGE_RESERVE_BYTES = 500 * 1024 ** 2;

/** Mirrors DownloadChecks.requiredFreeBytes, including rounding up to 1 byte. */
export const requiredStorageBytes = (remaining: number): number =>
  Number.isSafeInteger(remaining) && remaining >= 0
    ? remaining + Math.ceil(remaining / 20) + STORAGE_RESERVE_BYTES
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

/** 12 GB class phones report ~11.4–12.0 GB usable physical RAM (e.g. 11.65 GB on Galaxy S25 Ultra). */
export const RAM_12GB_THRESHOLD_BYTES = 10 * 1e9;
export const RAM_8GB_THRESHOLD_BYTES = 7e9;
export const RAM_6GB_THRESHOLD_BYTES = 5e9;
export const RAM_4GB_THRESHOLD_BYTES = 3e9;

export function sizeClassForDevice(
  bytes?: number,
): keyof typeof MAX_FILE_BYTES | null {
  if (
    typeof bytes !== 'number' ||
    !Number.isFinite(bytes) ||
    bytes < RAM_4GB_THRESHOLD_BYTES
  ) {
    return null;
  }
  if (bytes < RAM_6GB_THRESHOLD_BYTES) return 'small-light';
  if (bytes < RAM_8GB_THRESHOLD_BYTES) return 'small';
  return bytes < RAM_12GB_THRESHOLD_BYTES ? 'medium' : 'large';
}
