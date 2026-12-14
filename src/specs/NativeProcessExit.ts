import type {TurboModule} from 'react-native';
import {Platform, TurboModuleRegistry} from 'react-native';

/** One `ApplicationExitInfo` of the app's main process. */
export interface ProcessExitRecord {
  /** `ApplicationExitInfo.REASON_*`. */
  reason: number;
  /** `RunningAppProcessInfo.IMPORTANCE_*` at death. */
  importance: number;
  status: number;
  /** Epoch milliseconds. */
  timestamp: number;
  description: string;
}

export interface ProcessExitHistory {
  /** False below Android 11 (API 30), which keeps no exit history. */
  supported: boolean;
  /** Newest first. */
  records: ProcessExitRecord[];
}

export interface Spec extends TurboModule {
  getExitHistory(maxCount: number): Promise<ProcessExitHistory>;
}

// `get`, not `getEnforcing`: a missing module means "no exit history", and the
// load sentinel then works from its file alone.
const NativeProcessExit: Spec | null =
  Platform.OS === 'android'
    ? (TurboModuleRegistry.get<Spec>('ProcessExitModule') ?? null)
    : null;

export default NativeProcessExit;
