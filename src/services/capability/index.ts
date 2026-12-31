import {Platform} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import DeviceInfo from 'react-native-device-info';
import * as RNFS from '@dr.pogodin/react-native-fs';
import {BuildInfo} from 'llama.rn';

import NativeProcessExit from '../../specs/NativeProcessExit';

import {checkGpuSupport} from '../../utils/deviceCapabilities';
import {getAvailableDevices} from '../../utils/deviceSelection';
import NativeCapabilityBroker from '../../specs/NativeCapabilityBroker';

import {BrokerDeps} from './broker';
import {CapabilityProbe} from './probe';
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
  probeVerdict,
} from './broker';
export type {BrokerDeps, BrokerModel, BrokerResult} from './broker';
export {
  backendForDevices,
  buildLadder,
  probeBlocksSelection,
  rungsBelow,
} from './ladder';
export {
  CapabilityProbe,
  OPENCL_DENYLIST,
  PROBE_STORAGE_KEY,
  parseProbeLines,
  verdictFromLines,
} from './probe';
export type {OpenClDenyRule, ProbeDeps} from './probe';
export {Quarantine, QUARANTINE_STORAGE_KEY} from './quarantine';
export {latestLoadStats, withAnswer, withLoad} from './loadStats';
export type {LoadSettings, LoadStats} from './loadStats';
export {LoadSentinel, classifyLeftover, EXIT_REASON} from './sentinel';
export type {CrashRecovery, ExitRecord, SentinelRecord} from './sentinel';
export * from './types';

/** The app-wide quarantine list (one per process, cached after first read). */
export const backendQuarantine = new Quarantine({storage: AsyncStorage});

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

/**
 * The app-wide separate-process probe (Android with the native module only;
 * elsewhere it gives no verdict and the broker plans as before).
 */
export const capabilityProbe = new CapabilityProbe({
  run: NativeCapabilityBroker
    ? (target, timeoutMs) => NativeCapabilityBroker!.runProbe(target, timeoutMs)
    : null,
  storage: AsyncStorage,
  now: Date.now,
});

/**
 * Android build fingerprint plus the llama.rn build, so a system update or a
 * new engine build gives quarantined backends a fresh try. Stays on device.
 */
async function deviceFingerprint(): Promise<string> {
  const build = await DeviceInfo.getFingerprint();
  return `${build}|llama.rn:${BuildInfo.number}`;
}

export const capabilityDeps: BrokerDeps = {
  platform: () => Platform.OS,
  discoverDevices: getAvailableDevices,
  checkGpu: checkGpuSupport,
  probe: (target, fingerprint) => capabilityProbe.verdict(target, fingerprint),
  fingerprint: deviceFingerprint,
  quarantine: backendQuarantine,
  now: Date.now,
  sentinel: loadSentinel,
};
