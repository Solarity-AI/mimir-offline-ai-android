import {Platform} from 'react-native';

import {makeAutoObservable} from 'mobx';
import {makePersistable} from 'mobx-persist-store';
import AsyncStorage from '@react-native-async-storage/async-storage';

import {VoiceEntitlement, voiceModeDeviceSupported} from '../services/voice';

import {modelStore} from './ModelStore';

export type VoicePhase =
  | 'closed'
  | 'starting'
  | 'listening'
  | 'transcribing'
  | 'thinking'
  | 'speaking';

export type VoiceTransitionEvent =
  | 'enter'
  | 'ready'
  | 'utterance_ended'
  | 'transcribed'
  | 'speech_started'
  | 'turn_done'
  | 'exit';

/**
 * Explicit voice session transition table: each phase lists the exact events
 * allowed to move out of it and the next phase they lead to. Any (phase, event)
 * pair missing from this table is rejected so stale callbacks cannot leave
 * voice mode stuck in an invalid state.
 */
export const VOICE_PHASE_TRANSITIONS: Readonly<
  Record<
    VoicePhase,
    Readonly<Partial<Record<VoiceTransitionEvent, VoicePhase>>>
  >
> = {
  closed: {
    enter: 'starting',
    exit: 'closed',
  },
  starting: {
    ready: 'listening',
    exit: 'closed',
  },
  listening: {
    utterance_ended: 'transcribing',
    exit: 'closed',
  },
  transcribing: {
    transcribed: 'thinking',
    turn_done: 'listening',
    exit: 'closed',
  },
  thinking: {
    speech_started: 'speaking',
    turn_done: 'listening',
    exit: 'closed',
  },
  speaking: {
    turn_done: 'listening',
    exit: 'closed',
  },
};

export function nextVoicePhase(
  phase: VoicePhase,
  event: VoiceTransitionEvent,
): VoicePhase | null {
  return VOICE_PHASE_TRANSITIONS[phase][event] ?? null;
}

export function canTransitionVoicePhase(
  from: VoicePhase,
  to: VoicePhase,
): boolean {
  if (from === to) {
    return true;
  }
  return Object.values(VOICE_PHASE_TRANSITIONS[from]).includes(to);
}

export type VoiceError = 'transcribe_failed' | 'reply_failed' | 'speech_failed';

export type VoicePresentation = 'full' | 'bar';

/**
 * State of the hands-free voice session in chat. `phase`, `micMuted` and
 * `lastError` are written only by `useVoiceMode`; the view and the bar
 * write `presentation`.
 */
export class VoiceModeStore {
  phase: VoicePhase = 'closed';
  micMuted = false;
  presentation: VoicePresentation = 'full';
  lastError: VoiceError | null = null;
  /** E2E builds only: forces the default entitlement either way. */
  unlockOverride: boolean | null = null;
  /** The Settings switch; null follows the device gate. */
  userVoiceModeOverride: boolean | null = null;

  constructor() {
    makeAutoObservable(this, {}, {autoBind: true});
    makePersistable(this, {
      name: 'VoiceModeStore',
      properties: __E2E__
        ? ['userVoiceModeOverride', 'unlockOverride']
        : ['userVoiceModeOverride'],
      storage: AsyncStorage,
    });
  }

  /** The device meets voice mode's own gate (wider than dictation's). */
  get deviceSupported(): boolean {
    return voiceModeDeviceSupported(modelStore.deviceTier, Platform.OS);
  }

  /** Voice mode is offered: the user's choice, else the device gate. */
  get supported(): boolean {
    return this.userVoiceModeOverride ?? this.deviceSupported;
  }

  /** A session is open; changes only when one starts or ends. */
  get isOpen(): boolean {
    return this.phase !== 'closed';
  }

  /** The full voice view covers the chat. */
  get isFullViewOpen(): boolean {
    return this.phase !== 'closed' && this.presentation === 'full';
  }

  get isUnlocked(): boolean {
    return voiceEntitlement.source.isUnlocked();
  }

  /**
   * `useVoiceMode` only: advances the voice session along the explicit
   * `VOICE_PHASE_TRANSITIONS` table. Returns `false` and leaves `phase`
   * unchanged when `event` is not valid for the current phase.
   */
  transition(event: VoiceTransitionEvent): boolean {
    const next = nextVoicePhase(this.phase, event);
    if (!next) {
      return false;
    }
    this.setPhase(next);
    return true;
  }

  /** `useVoiceMode` only. */
  setPhase(phase: VoicePhase): void {
    if (phase !== this.phase) {
      this.lastError = null;
    }
    this.phase = phase;
    if (phase === 'closed') {
      this.micMuted = false;
      this.presentation = 'full';
    }
  }

  /** `useVoiceMode` only. */
  setMicMuted(muted: boolean): void {
    this.micMuted = muted;
  }

  /** `useVoiceMode` only. */
  setLastError(error: VoiceError | null): void {
    this.lastError = error;
  }

  setPresentation(presentation: VoicePresentation): void {
    this.presentation = presentation;
  }

  setUserVoiceModeOverride(enabled: boolean): void {
    this.userVoiceModeOverride = enabled;
  }

  /** E2E drivers only. */
  setUnlockOverride(unlocked: boolean | null): void {
    this.unlockOverride = unlocked;
  }
}

export const voiceModeStore = new VoiceModeStore();

// The fork has no purchase gate: voice mode is unlocked unless an E2E driver
// forces the override, and the paywall hook just continues.
export const voiceEntitlement = new VoiceEntitlement({
  isUnlocked: () => voiceModeStore.unlockOverride ?? true,
  openPaywall: ({onUnlocked}) => onUnlocked(),
});
