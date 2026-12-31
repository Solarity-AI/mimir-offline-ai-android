import {fromByteArray} from 'base64-js';
import {when} from 'mobx';

import {speechVad, whisperAsrEngine} from '../asr';
import type {AsrTier, AsrTranscript} from '../asr';
import {getEngine, ttsRuntime} from '../tts';
import {asrStore, chatSessionStore, ttsStore} from '../../store';
import {vtrace} from '../../utils/voiceTrace';

import type {
  VoiceEngine,
  VoiceTurn,
  VoiceTurnEvents,
  VoiceTurnOutcome,
  VoiceTurnPort,
} from './types';

const findTurn = (turnId: string) => {
  for (const session of chatSessionStore.sessions) {
    const message = session.messages.find(m => m.id === turnId);
    if (message) {
      return {sessionId: session.id, message};
    }
  }
  return null;
};

/**
 * Whisper, then the chat model through the normal send path, then TTS.
 * The prepared Whisper tier and the voice's engine stay resident from
 * `prepare` to `release`.
 */
export class CascadeVoiceEngine implements VoiceEngine {
  readonly id = 'cascade';
  private tier: AsrTier | null = null;
  private prepareEpoch = 0;

  async prepare(tier: AsrTier): Promise<void> {
    const epoch = ++this.prepareEpoch;
    const started = Date.now();
    await whisperAsrEngine.preload(tier);
    if (epoch !== this.prepareEpoch) {
      await this.releaseWhisper();
      return;
    }
    const whisperLoaded = Date.now();
    const voice = ttsStore.currentVoice;
    if (voice) {
      await ttsRuntime.acquire(getEngine(voice.engine), async () => {});
      if (epoch !== this.prepareEpoch) {
        if (!ttsStore.streamsReplies) {
          await ttsRuntime.release();
        }
        return;
      }
    }
    this.tier = tier;
    if (__DEV__) {
      console.log(
        `[voiceMode] prepare: whisper ${whisperLoaded - started} ms, voice ${
          Date.now() - whisperLoaded
        } ms`,
      );
    }
  }

  async release(): Promise<void> {
    this.prepareEpoch++;
    this.tier = null;
    await this.releaseWhisper();
    if (!ttsStore.streamsReplies) {
      await ttsRuntime.release();
    }
  }

  /**
   * A dictation can start while a closed session still waits for its answer to
   * stop. It uses the same Whisper, and a release would drop its text, so
   * Whisper is then freed once the dictation has ended.
   */
  private async releaseWhisper(): Promise<void> {
    if (!asrStore.isDictating) {
      await whisperAsrEngine.release();
      return;
    }
    when(
      () => !asrStore.isDictating,
      () => {
        whisperAsrEngine.release().catch(err => {
          console.warn('[voiceMode] release after dictation failed:', err);
        });
      },
    );
  }

  runTurn(
    utterance: Uint8Array,
    port: VoiceTurnPort,
    on: VoiceTurnEvents,
  ): VoiceTurn {
    let aborted = false;
    let turnId: string | null = null;
    let sending: Promise<void> | null = null;
    let interrupting: Promise<void> | null = null;
    let chatWait: (Promise<void> & {cancel(): void}) | null = null;
    let idleWait: (Promise<void> & {cancel(): void}) | null = null;
    let finished = false;

    const interrupt = (): Promise<void> => {
      if (finished) {
        return Promise.resolve();
      }
      interrupting ??= (async () => {
        aborted = true;
        chatWait?.cancel();
        idleWait?.cancel();
        vtrace('turn.interrupt', {sending: !!sending, turnId});
        if (!sending) {
          await whisperAsrEngine.cancelTranscription().catch(err => {
            console.warn('[voiceMode] cancel transcription failed:', err);
          });
          return;
        }
        const stopping = ttsStore.stop('interrupt').catch(() => {});
        port.stop();
        await sending.catch(() => {});
        await stopping;
        idleWait?.cancel();
      })();
      return interrupting;
    };

    const run = async (): Promise<VoiceTurnOutcome> => {
      const vad = speechVad(utterance);
      vtrace('vad', {
        passed: vad.passed,
        voicedMs: vad.voicedMs,
        ms: Math.round(vad.durationMs),
      });
      if (!vad.passed) {
        return 'empty';
      }
      // Like dictation: Whisper and a model on the CPU share the same cores. The
      // question has to wait for that answer anyway before it can be sent.
      while (!aborted && asrStore.chatBusyOnCpu) {
        chatWait = when(() => !asrStore.chatBusyOnCpu);
        try {
          await chatWait;
        } catch {
          // Cancelled by interrupt().
        } finally {
          chatWait = null;
        }
      }
      if (aborted) {
        return 'interrupted';
      }
      let transcript: AsrTranscript;
      try {
        const {tier} = this;
        if (!tier) {
          throw new Error('voice engine not prepared');
        }
        transcript = await asrStore.trackDecode(() =>
          whisperAsrEngine.transcribe(fromByteArray(utterance), {
            tier,
            language: asrStore.spokenLanguage ?? undefined,
          }),
        );
      } catch (err) {
        if (aborted) {
          return 'interrupted';
        }
        console.warn('[voiceMode] transcribe failed:', err);
        return 'transcribe_failed';
      }
      if (aborted) {
        return 'interrupted';
      }
      const text = transcript.text.trim();
      vtrace('asr', {chars: text.length, rawChars: transcript.text.length});
      if (!text) {
        return 'empty';
      }
      on.transcribed(text);
      if (aborted) {
        if (interrupting) {
          await interrupting;
        }
        return 'interrupted';
      }
      const stopWatching = when(
        () => {
          const startedId = ttsStore.voiceSpeechStarted;
          return startedId !== null && startedId === turnId;
        },
        () => on.speechStarted(),
      );
      let sendFailed = false;
      try {
        try {
          sending = port.send(text, id => {
            turnId = id;
          });
          await sending;
        } catch (err) {
          console.warn('[voiceMode] reply failed:', err);
          sendFailed = true;
        }
        vtrace('turn.sent', {turnId, failed: sendFailed});
        if (!aborted) {
          idleWait = when(() => ttsStore.playbackState.mode === 'idle');
          try {
            await idleWait;
          } catch {
            // Cancelled by interrupt().
          } finally {
            idleWait = null;
          }
        }
        vtrace('turn.idle');
      } finally {
        stopWatching();
      }

      if (interrupting) {
        await interrupting;
        return 'interrupted';
      }
      const turn = turnId ? findTurn(turnId) : null;
      if (sendFailed || !turn || turn.message.metadata?.interrupted) {
        return 'reply_failed';
      }
      if (ttsStore.voiceStreamFailed === turnId) {
        return 'speech_failed';
      }
      return 'answered';
    };
    const done = run().finally(() => {
      finished = true;
    });

    return {done, interrupt};
  }
}
