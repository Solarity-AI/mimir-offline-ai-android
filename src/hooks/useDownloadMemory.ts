import {useEffect, useState} from 'react';
import {AppState, Platform} from 'react-native';
import {readTotalMemory} from '../services/memory';
import {readLiveMemoryState} from '../services/memory/live';
import type {PreDownloadFitOptions} from '../utils/preDownloadFit';

export type DownloadMemory = Pick<
  PreDownloadFitOptions,
  'deviceMemoryBytes' | 'availableBytes' | 'lowMemory' | 'lowMemThresholdBytes'
>;

// undefined means pending. An empty object means the reading failed.
// A fresh reading before each actual load remains authoritative.
export function useDownloadMemory(providedTotal?: number) {
  const [memory, setMemory] = useState<DownloadMemory>();
  useEffect(() => {
    let sequence = 0;
    const refresh = async () => {
      const current = ++sequence;
      setMemory(undefined);
      try {
        const [total, live] = await Promise.all([
          providedTotal == null ? readTotalMemory() : undefined,
          Platform.OS === 'android' ? readLiveMemoryState() : null,
        ]);
        if (sequence !== current) {
          return;
        }
        const deviceMemoryBytes =
          providedTotal ??
          (total?.state === 'read' ? total.bytes : live?.totalBytes);
        if (
          !deviceMemoryBytes ||
          (Platform.OS === 'android' && live?.availableBytes == null)
        ) {
          setMemory({});
          return;
        }
        setMemory({
          deviceMemoryBytes,
          availableBytes: live?.availableBytes,
          lowMemory: live?.lowMemory,
          lowMemThresholdBytes: live?.lowMemThresholdBytes,
        });
      } catch {
        if (sequence === current) {
          setMemory({});
        }
      }
    };
    refresh();
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') {
        refresh();
      }
    });
    return () => {
      ++sequence;
      listener.remove();
    };
  }, [providedTotal]);
  return memory;
}
