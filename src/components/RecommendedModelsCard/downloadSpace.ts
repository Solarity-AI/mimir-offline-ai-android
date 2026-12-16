import {useContext, useEffect, useState} from 'react';
import {AppState} from 'react-native';
import DeviceInfo from 'react-native-device-info';

import {t} from '../../locales';
import {formatBytes, L10nContext} from '../../utils';
import {canFitInStorage, requiredStorageBytes} from '../../utils/modelStorage';

export function useFreeStorage() {
  const [bytes, setBytes] = useState<number | null>();
  useEffect(() => {
    let read = 0;
    const check = async () => {
      const seq = ++read;
      let free = NaN;
      try {
        free = await DeviceInfo.getFreeDiskStorage('important');
      } catch {
        // An unavailable reading keeps downloads disabled.
      }
      if (seq === read) {
        setBytes(Number.isFinite(free) && free >= 0 ? free : null);
      }
    };
    check();
    const timer = setInterval(check, 10000);
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        check();
      }
    });
    return () => {
      ++read;
      clearInterval(timer);
      subscription.remove();
    };
  }, []);
  return bytes;
}

export const sizeLabel = (bytes: number) => formatBytes(bytes, 2, false, true);

export function useSpaceLabel() {
  const copy = useContext(L10nContext).models.download;
  return (size: number, free?: number | null) => {
    if (free == null) {
      return free === undefined ? copy.checking : copy.unknown;
    }
    if (!(size > 0)) {
      return copy.fileUnknown;
    }
    return canFitInStorage(size, free)
      ? t(copy.size, {size: sizeLabel(size), free: sizeLabel(free)})
      : t(copy.noSpace, {
          need: sizeLabel(requiredStorageBytes(size)),
          free: sizeLabel(free),
        });
  };
}
