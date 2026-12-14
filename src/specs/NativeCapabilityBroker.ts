import type {TurboModule} from 'react-native';
import {Platform, TurboModuleRegistry} from 'react-native';

export interface Spec extends TurboModule {
  /**
   * Run the capability probe for one backend (`opencl` or `hexagon`) in the
   * separate `:capprobe` process. Resolves with `key=value` lines (parsed by
   * `services/capability/probe.ts`). A probe that crashes or hangs resolves
   * with `status=probe-crashed` or `status=probe-timeout`; the app process
   * never runs the driver code itself.
   */
  runProbe(target: string, timeoutMs: number): Promise<string>;
}

// `get`, not `getEnforcing`: a missing module means "no probe", and the broker
// then plans exactly as it did without one.
const NativeCapabilityBroker: Spec | null =
  Platform.OS === 'android'
    ? (TurboModuleRegistry.get<Spec>('CapabilityBroker') ?? null)
    : null;

export default NativeCapabilityBroker;
