import {Platform} from 'react-native';
import {runInAction} from 'mobx';
import {makePersistable} from 'mobx-persist-store';

import {mockASRStore} from '../../../__mocks__/stores/asrStore';
import {mockModelStore} from '../../../__mocks__/stores/modelStore';

jest.mock('../ModelStore', () => ({
  modelStore: require('../../../__mocks__/stores/modelStore').mockModelStore,
}));

import {
  VOICE_PHASE_TRANSITIONS,
  VoiceModeStore,
  VoicePhase,
  VoiceTransitionEvent,
  canTransitionVoicePhase,
  nextVoicePhase,
  voiceEntitlement,
  voiceModeStore,
} from '../VoiceModeStore';

describe('VoiceModeStore', () => {
  const defaultSource = voiceEntitlement.source;

  afterEach(() => {
    voiceEntitlement.register(defaultSource);
    voiceModeStore.setUnlockOverride(null);
    runInAction(() => {
      voiceModeStore.userVoiceModeOverride = null;
    });
    (global as any).__DEV__ = true;
    (global as any).__E2E__ = true;
  });

  it.each([
    ['android', 'flagship', true],
    ['android', 'high', true],
    ['android', 'mid', false],
    ['android', 'low', false],
    ['ios', 'flagship', true],
    ['ios', 'high', true],
    ['ios', 'mid', true],
    ['ios', 'low', false],
    ['ios', null, false],
  ] as const)('%s, device tier %s → supported %s', (os, tier, supported) => {
    const platform = Platform.OS;
    Platform.OS = os;
    runInAction(() => {
      mockModelStore.deviceTier = tier;
    });
    expect(voiceModeStore.supported).toBe(supported);
    Platform.OS = platform;
  });

  it.each([
    ['low', true, true],
    ['high', false, false],
    ['low', null, false],
    ['high', null, true],
  ] as const)(
    'Android tier %s with the Settings override %s → supported %s',
    (tier, override, supported) => {
      const platform = Platform.OS;
      Platform.OS = 'android';
      runInAction(() => {
        mockModelStore.deviceTier = tier;
      });
      if (override !== null) {
        voiceModeStore.setUserVoiceModeOverride(override);
      }
      expect(voiceModeStore.supported).toBe(supported);
      expect(voiceModeStore.deviceSupported).toBe(tier === 'high');
      Platform.OS = platform;
    },
  );

  it("keeps dictation's own, narrower gate", () => {
    const platform = Platform.OS;
    Platform.OS = 'ios';
    runInAction(() => {
      mockModelStore.deviceTier = 'mid';
    });
    expect(voiceModeStore.supported).toBe(true);
    expect(mockASRStore.deviceSupported).toBe(false);
    Platform.OS = platform;
  });

  it('is unlocked by default, with no purchase gate', () => {
    expect(voiceModeStore.isUnlocked).toBe(true);
  });

  it('the dev override still locks the default source', () => {
    voiceModeStore.setUnlockOverride(false);
    expect(voiceModeStore.isUnlocked).toBe(false);
    voiceModeStore.setUnlockOverride(null);
    expect(voiceModeStore.isUnlocked).toBe(true);
  });

  it('a registered source decides, and its paywall opens', () => {
    const source = {isUnlocked: () => false, openPaywall: jest.fn()};
    voiceEntitlement.register(source);

    expect(voiceModeStore.isUnlocked).toBe(false);
    const onUnlocked = jest.fn();
    voiceEntitlement.source.openPaywall({onUnlocked});
    expect(source.openPaywall).toHaveBeenCalledWith({onUnlocked});
  });

  it('the default paywall continues at once', () => {
    const onUnlocked = jest.fn();
    voiceEntitlement.source.openPaywall({onUnlocked});
    expect(onUnlocked).toHaveBeenCalledTimes(1);
  });

  describe('the device gate', () => {
    it.each([
      ['low', null, false],
      ['low', true, true],
      ['high', null, true],
      ['high', false, false],
    ] as const)(
      'keeps the device gate: Android tier %s with the Settings override %s → supported %s',
      (tier, override, supported) => {
        const platform = Platform.OS;
        Platform.OS = 'android';
        runInAction(() => {
          mockModelStore.deviceTier = tier;
        });
        if (override !== null) {
          voiceModeStore.setUserVoiceModeOverride(override);
        }
        expect(voiceModeStore.supported).toBe(supported);
        Platform.OS = platform;
      },
    );
  });

  it('persists the Settings override, and the unlock override only in E2E builds', () => {
    (global as any).__DEV__ = true;
    (global as any).__E2E__ = false;
    const dev = new VoiceModeStore();
    expect(makePersistable).toHaveBeenCalledWith(
      dev,
      expect.objectContaining({properties: ['userVoiceModeOverride']}),
    );

    (global as any).__E2E__ = true;
    const e2e = new VoiceModeStore();
    expect(makePersistable).toHaveBeenCalledWith(
      e2e,
      expect.objectContaining({
        properties: ['userVoiceModeOverride', 'unlockOverride'],
      }),
    );
  });

  it('reports open and full-view states that change only when a session opens, closes or collapses', () => {
    const store = new VoiceModeStore();
    expect([store.isOpen, store.isFullViewOpen]).toEqual([false, false]);
    store.setPhase('listening');
    expect([store.isOpen, store.isFullViewOpen]).toEqual([true, true]);
    store.setPresentation('bar');
    expect([store.isOpen, store.isFullViewOpen]).toEqual([true, false]);
  });

  it('closing resets mute, presentation and the error', () => {
    const store = new VoiceModeStore();
    store.setPhase('listening');
    store.setMicMuted(true);
    store.setPresentation('bar');
    store.setLastError('reply_failed');

    store.setPhase('closed');

    expect(store.micMuted).toBe(false);
    expect(store.presentation).toBe('full');
    expect(store.lastError).toBeNull();
  });

  it('a phase change clears the error; the same phase keeps it', () => {
    const store = new VoiceModeStore();
    store.setPhase('listening');
    store.setLastError('transcribe_failed');
    store.setPhase('listening');
    expect(store.lastError).toBe('transcribe_failed');
    store.setPhase('transcribing');
    expect(store.lastError).toBeNull();
  });

  describe('explicit phase state machine (#34)', () => {
    const ALL_PHASES: VoicePhase[] = [
      'closed',
      'starting',
      'listening',
      'transcribing',
      'thinking',
      'speaking',
    ];
    const ALL_EVENTS: VoiceTransitionEvent[] = [
      'enter',
      'ready',
      'utterance_ended',
      'transcribed',
      'speech_started',
      'turn_done',
      'exit',
    ];

    const VALID_EDGES: Array<[VoicePhase, VoiceTransitionEvent, VoicePhase]> = [
      ['closed', 'enter', 'starting'],
      ['closed', 'exit', 'closed'],
      ['starting', 'ready', 'listening'],
      ['starting', 'exit', 'closed'],
      ['listening', 'utterance_ended', 'transcribing'],
      ['listening', 'exit', 'closed'],
      ['transcribing', 'transcribed', 'thinking'],
      ['transcribing', 'turn_done', 'listening'],
      ['transcribing', 'exit', 'closed'],
      ['thinking', 'speech_started', 'speaking'],
      ['thinking', 'turn_done', 'listening'],
      ['thinking', 'exit', 'closed'],
      ['speaking', 'turn_done', 'listening'],
      ['speaking', 'exit', 'closed'],
    ];

    it.each(VALID_EDGES)(
      'allows %s --(%s)--> %s and updates store state',
      (from, event, expected) => {
        const store = new VoiceModeStore();
        store.setPhase(from);
        expect(nextVoicePhase(from, event)).toBe(expected);
        expect(canTransitionVoicePhase(from, expected)).toBe(true);
        expect(store.transition(event)).toBe(true);
        expect(store.phase).toBe(expected);
      },
    );

    const INVALID_EDGES: Array<[VoicePhase, VoiceTransitionEvent]> = [];
    for (const phase of ALL_PHASES) {
      for (const event of ALL_EVENTS) {
        if (!VOICE_PHASE_TRANSITIONS[phase][event]) {
          INVALID_EDGES.push([phase, event]);
        }
      }
    }

    it.each(INVALID_EDGES)(
      'rejects invalid transition %s --(%s)--> without changing phase',
      (from, event) => {
        const store = new VoiceModeStore();
        store.setPhase(from);
        store.setLastError('reply_failed');
        expect(nextVoicePhase(from, event)).toBeNull();
        expect(store.transition(event)).toBe(false);
        expect(store.phase).toBe(from);
        expect(store.lastError).toBe('reply_failed');
      },
    );

    it('rejects impossible direct jumps in canTransitionVoicePhase', () => {
      expect(canTransitionVoicePhase('closed', 'speaking')).toBe(false);
      expect(canTransitionVoicePhase('starting', 'thinking')).toBe(false);
      expect(canTransitionVoicePhase('listening', 'speaking')).toBe(false);
      expect(canTransitionVoicePhase('speaking', 'transcribing')).toBe(false);
    });

    it('drives a full voice turn cycle and clean exit via transition()', () => {
      const store = new VoiceModeStore();
      expect(store.phase).toBe('closed');
      expect(store.transition('enter')).toBe(true);
      expect(store.phase).toBe('starting');
      expect(store.transition('ready')).toBe(true);
      expect(store.phase).toBe('listening');
      expect(store.transition('utterance_ended')).toBe(true);
      expect(store.phase).toBe('transcribing');
      expect(store.transition('transcribed')).toBe(true);
      expect(store.phase).toBe('thinking');
      expect(store.transition('speech_started')).toBe(true);
      expect(store.phase).toBe('speaking');
      expect(store.transition('turn_done')).toBe(true);
      expect(store.phase).toBe('listening');
      expect(store.transition('exit')).toBe(true);
      expect(store.phase).toBe('closed');
    });
  });
});
