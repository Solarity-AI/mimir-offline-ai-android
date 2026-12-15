import DeviceInfo from 'react-native-device-info';

import {modelStore} from '../../store';

import {totalMemoryLine} from './policy';
import type {MemoryOperation, TotalRead} from './types';

export type Budget =
  | {kind: 'line'; fitBytes: number; totalBytes: number}
  | {kind: 'unavailable'; error: unknown};

export const readTotalMemory = async (): Promise<TotalRead> => {
  try {
    const bytes = await DeviceInfo.getTotalMemory();
    // Android's device-info resolves -1 when it cannot reach ActivityManager.
    if (!(bytes > 0) || !Number.isFinite(bytes)) {
      return {state: 'failed', error: new Error(`Total memory read ${bytes}`)};
    }
    return {state: 'read', bytes};
  } catch (error) {
    return {state: 'failed', error};
  }
};

/** The total-RAM line for this device, or undefined when the total is unread. */
export const readTotalMemoryLine = async (): Promise<number | undefined> => {
  const total = await readTotalMemory();
  return total.state === 'read' ? totalMemoryLine(total.bytes) : undefined;
};

const unread = (total: TotalRead): unknown =>
  total.state === 'failed' ? total.error : new Error('Total memory not read');

export const budgetFor = (op: MemoryOperation, total: TotalRead): Budget => {
  const {largestSuccessfulLoad, availableMemoryCeiling} = modelStore;
  const calibrated =
    largestSuccessfulLoad !== undefined || availableMemoryCeiling !== undefined;
  const calibratedLine = Math.max(
    largestSuccessfulLoad ?? 0,
    availableMemoryCeiling ?? 0,
  );
  const totalBytes = total.state === 'read' ? total.bytes : undefined;

  switch (op) {
    case 'load':
      if (calibrated) {
        return {
          kind: 'line',
          fitBytes: calibratedLine,
          totalBytes: totalBytes ?? Infinity,
        };
      }
      if (totalBytes === undefined) {
        return {kind: 'unavailable', error: unread(total)};
      }
      // Cold start: no calibration data yet, use conservative fallback
      // Use heuristic: min(60% of RAM, RAM - 1.2GB)
      return {kind: 'line', fitBytes: totalMemoryLine(totalBytes), totalBytes};
    case 'badge':
      if (totalBytes === undefined) {
        return {kind: 'unavailable', error: unread(total)};
      }
      return {kind: 'line', fitBytes: calibratedLine, totalBytes};
    case 'context':
      return {
        kind: 'line',
        fitBytes: calibratedLine,
        totalBytes: totalBytes ?? 0,
      };
  }
};
