import {useEffect, useState, useContext} from 'react';

import DeviceInfo from 'react-native-device-info';

import {formatBytes, hasEnoughSpace} from '../utils';
import {L10nContext} from '../utils';
import {t} from '../locales';

import {Model, ModelOrigin} from '../utils/types';

interface StorageCheckOptions {
  /**
   * Whether to periodically check storage.
   * If false, storage will only be checked once.
   * @default true
   */
  enablePeriodicCheck?: boolean;
  /**
   * Interval in milliseconds for storage checks when periodic checking is enabled
   * @default 10000 (10 seconds)
   */
  checkInterval?: number;
}

export const useStorageCheck = (
  model: Model,
  options: StorageCheckOptions = {},
) => {
  const {enablePeriodicCheck = true, checkInterval = 10000} = options;
  const l10n = useContext(L10nContext);

  const [storageStatus, setStorageStatus] = useState({
    isOk: true,
    message: '',
  });
  // The store updates these fields on the same model object.
  const skipCheck =
    model.isDownloaded || model.isLocal || model.origin === ModelOrigin.LOCAL;

  // Effect to check storage and set up periodic checking if enabled
  useEffect(() => {
    if (skipCheck) {
      setStorageStatus(prev =>
        prev.isOk && prev.message === '' ? prev : {isOk: true, message: ''},
      );
      return;
    }

    let sequence = 0;

    const checkStorage = async () => {
      const current = ++sequence;
      try {
        const isEnoughSpace = await hasEnoughSpace(model);
        if (current !== sequence) {
          return;
        }

        if (!isEnoughSpace) {
          const freeDisk = await DeviceInfo.getFreeDiskStorage('important');
          if (current !== sequence) {
            return;
          }

          // Use localized template string with variables
          const message = t(l10n.storage.lowStorage, {
            modelSize: formatBytes(model.size),
            freeSpace: formatBytes(freeDisk),
          });

          setStorageStatus({
            isOk: false,
            message,
          });
        } else {
          setStorageStatus({
            isOk: true,
            message: '',
          });
        }
      } catch (error) {
        if (current === sequence) {
          console.error('Storage check failed:', error);
          setStorageStatus({isOk: false, message: l10n.storage.checkFailed});
        }
      }
    };

    checkStorage();
    let intervalId: NodeJS.Timeout | undefined;
    if (enablePeriodicCheck) {
      intervalId = setInterval(checkStorage, checkInterval);
    }

    return () => {
      ++sequence;
      if (intervalId) {
        clearInterval(intervalId);
      }
    };
  }, [model, skipCheck, enablePeriodicCheck, checkInterval, l10n]);

  return storageStatus;
};
