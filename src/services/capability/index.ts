import {Platform} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import DeviceInfo from 'react-native-device-info';
import * as RNFS from '@dr.pogodin/react-native-fs';
import {BuildInfo} from 'llama.rn';

import NativeProcessExit from '../../specs/NativeProcessExit';

import {checkGpuSupport} from '../../utils/deviceCapabilities';
import {getAvailableDevices} from '../../utils/deviceSelection';

import {BrokerDeps} from './broker';
import {Quarantine} from './quarantine';
import {
  ExitHistory,
  LoadSentinel,
  SENTINEL_DIR,
  SENTINEL_FILE,
  SentinelFile,
} from './sentinel';

export {
  initWithFallback,
  isBackendInitError,
  modelQuarantineKey,
  probeCapabilities,
} from './broker';
export type {BrokerDeps, BrokerModel, BrokerResult} from './broker';
export {backendForDevices, buildLadder, rungsBelow} from './ladder';
export {Quarantine, QUARANTINE_STORAGE_KEY} from './quarantine';
export {LoadSentinel, classifyLeftover, EXIT_REASON} from './sentinel';
export type {CrashRecovery, ExitRecord, SentinelRecord} from './sentinel';
export * from './types';

/** The app-wide quarantine list (one per process, cached after first read). */
export const backendQuarantine = new Quarantine({storage: AsyncStorage});

/**
 * Android build fingerprint plus the llama.rn build, so a system update or a
 * new engine build gives quarantined backends a fresh try. Stays on device.
 */
async function deviceFingerprint(): Promise<string> {
  const build = await DeviceInfo.getFingerprint();
  return `${build}|llama.rn:${BuildInfo.number}`;
}

/** `files/engine/load.sentinel` in the app's private storage. */
const sentinelFile = (): SentinelFile => {
  const dir = `${RNFS.DocumentDirectoryPath}/${SENTINEL_DIR}`;
  const path = `${dir}/${SENTINEL_FILE}`;
  return {
    read: async () =>
      (await RNFS.exists(path)) ? RNFS.readFile(path, 'utf8') : null,
    write: async text => {
      await RNFS.mkdir(dir);
      await RNFS.writeFile(path, text, 'utf8');
    },
    remove: async () => {
      if (await RNFS.exists(path)) {
        await RNFS.unlink(path);
      }
    },
  };
};

/** The last exits Android kept (API 30+); null below that or without the module. */
const EXIT_HISTORY_SIZE = 5;
const exitHistory: ExitHistory = async () => {
  if (!NativeProcessExit) {
    return null;
  }
  const history = await NativeProcessExit.getExitHistory(EXIT_HISTORY_SIZE);
  return history.supported ? history.records : null;
};

/** The app-wide load sentinel (Android only). */
export const loadSentinel = new LoadSentinel({
  platform: () => Platform.OS,
  file: sentinelFile(),
  exitHistory,
  quarantine: backendQuarantine,
  appVersion: () => DeviceInfo.getVersion(),
  now: Date.now,
});

export const capabilityDeps: BrokerDeps = {
  platform: () => Platform.OS,
  discoverDevices: getAvailableDevices,
  checkGpu: checkGpuSupport,
  fingerprint: deviceFingerprint,
  quarantine: backendQuarantine,
  now: Date.now,
  sentinel: loadSentinel,
};
