import NativeHardwareInfo from '../../specs/NativeHardwareInfo';
import {readTotalMemory} from './budget';

/**
 * Read the phone's live available memory, low-memory threshold and total RAM.
 * Uses `NativeHardwareInfo.getMemoryInfo()` when present, falling back to
 * `getAvailableMemory()` + `DeviceInfo.getTotalMemory()`.
 */
export const readLiveMemoryState = async (): Promise<{
  totalBytes: number;
  availableBytes?: number;
  lowMemThresholdBytes?: number;
  lowMemory?: boolean;
} | null> => {
  let totalBytes = 0;
  let availableBytes: number | undefined;
  let lowMemThresholdBytes: number | undefined;
  let lowMemory = false;

  try {
    if (typeof NativeHardwareInfo.getMemoryInfo === 'function') {
      const info = await NativeHardwareInfo.getMemoryInfo();
      if (info) {
        if (info.totalBytes > 0 && Number.isFinite(info.totalBytes)) {
          totalBytes = info.totalBytes;
        }
        const avail =
          info.availableBytes > 0 && Number.isFinite(info.availableBytes)
            ? info.availableBytes
            : 0;
        const memAvail =
          info.memAvailableBytes > 0 && Number.isFinite(info.memAvailableBytes)
            ? info.memAvailableBytes
            : 0;
        if (avail > 0 && memAvail > 0) {
          availableBytes = Math.min(avail, memAvail);
        } else if (avail > 0 || memAvail > 0) {
          availableBytes = avail || memAvail;
        }
        if (
          info.lowMemThresholdBytes > 0 &&
          Number.isFinite(info.lowMemThresholdBytes)
        ) {
          lowMemThresholdBytes = info.lowMemThresholdBytes;
        }
        lowMemory = Boolean(info.lowMemory);
      }
    }
  } catch (error) {
    console.warn('[ModelStore] Native getMemoryInfo failed:', error);
  }

  if (availableBytes === undefined) {
    try {
      const avail = await NativeHardwareInfo.getAvailableMemory();
      if (avail > 0 && Number.isFinite(avail)) {
        availableBytes = avail;
      }
    } catch (error) {
      console.warn('[ModelStore] Native getAvailableMemory failed:', error);
    }
  }

  if (!(totalBytes > 0)) {
    const total = await readTotalMemory();
    if (total.state === 'read' && total.bytes > 0) {
      totalBytes = total.bytes;
    }
  }

  if (!(totalBytes > 0) && availableBytes === undefined) {
    return null;
  }

  return {totalBytes, availableBytes, lowMemThresholdBytes, lowMemory};
};
