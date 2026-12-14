import {Platform} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import DeviceInfo from 'react-native-device-info';
import {BuildInfo} from 'llama.rn';

import {checkGpuSupport} from '../../utils/deviceCapabilities';
import {getAvailableDevices} from '../../utils/deviceSelection';

import {BrokerDeps} from './broker';
import {Quarantine} from './quarantine';

export {
  initWithFallback,
  isBackendInitError,
  modelQuarantineKey,
  probeCapabilities,
} from './broker';
export type {BrokerDeps, BrokerModel, BrokerResult} from './broker';
export {backendForDevices, buildLadder, rungsBelow} from './ladder';
export {Quarantine, QUARANTINE_STORAGE_KEY} from './quarantine';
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

export const capabilityDeps: BrokerDeps = {
  platform: () => Platform.OS,
  discoverDevices: getAvailableDevices,
  checkGpu: checkGpuSupport,
  fingerprint: deviceFingerprint,
  quarantine: backendQuarantine,
  now: Date.now,
};
