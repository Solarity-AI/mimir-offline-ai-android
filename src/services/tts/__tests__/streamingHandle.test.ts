import Speech from '@pocketpalai/react-native-speech';
import {waitFor} from '@testing-library/react-native';

import {
  __getCreatedStreams,
  __resetCreatedStreams,
} from '../../../../__mocks__/external/@pocketpalai/react-native-speech';

import {ttsRuntime} from '../runtime';
import {createEngineStreamingHandle} from '../streamingHandle';
import type {Engine} from '../types';

const engine = {
  id: 'kokoro',
  loadInto: jest.fn().mockResolvedValue(undefined),
} as unknown as Engine;

describe('createEngineStreamingHandle', () => {
  beforeEach(() => {
    __resetCreatedStreams();
    ttsRuntime._resetForTests();
  });

  it('passes stream options to the library and subscribes progress once', async () => {
    const onProgress = jest.fn();

    createEngineStreamingHandle(engine, 'voice-1', {
      firstChunk: 'clause',
      stripMarkdown: false,
      onProgress,
    });

    await waitFor(() => expect(__getCreatedStreams()).toHaveLength(1));
    expect(Speech.createSpeechStream).toHaveBeenCalledWith('voice-1', {
      targetChars: 300,
      firstChunk: 'clause',
      stripMarkdown: false,
    });
    const [stream] = __getCreatedStreams();
    expect(stream!.onProgress).toHaveBeenCalledTimes(1);
    expect(stream!.onProgress).toHaveBeenCalledWith(onProgress);
  });

  it('subscribes nothing without a progress listener', async () => {
    createEngineStreamingHandle(engine, 'voice-1');

    await waitFor(() => expect(__getCreatedStreams()).toHaveLength(1));
    expect(__getCreatedStreams()[0]!.onProgress).not.toHaveBeenCalled();
  });

  it('creates no stream when cancelled while waiting', async () => {
    let release!: () => void;
    const handle = createEngineStreamingHandle(
      engine,
      'voice-1',
      {onProgress: jest.fn()},
      new Promise<void>(resolve => {
        release = resolve;
      }),
    );

    await handle.cancel();
    release();
    await new Promise(resolve => setImmediate(resolve));

    expect(__getCreatedStreams()).toHaveLength(0);
  });

  it('suppresses unhandled rejection when acquire fails after cancel while finalize still rejects', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      let rejectLoad!: (err: Error) => void;
      const failingEngine = {
        id: 'kokoro',
        loadInto: jest.fn(
          () =>
            new Promise<void>((_resolve, reject) => {
              rejectLoad = reject;
            }),
        ),
      } as unknown as Engine;

      const cancelledHandle = createEngineStreamingHandle(
        failingEngine,
        'voice-1',
      );
      await new Promise(resolve => setImmediate(resolve));
      await cancelledHandle.cancel();
      rejectLoad(new Error('load failed'));
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(unhandled).toHaveLength(0);

      // Finalize on an active handle still rejects with the acquire error.
      const activeEngine = {
        id: 'kokoro',
        loadInto: jest.fn().mockRejectedValue(new Error('boom')),
      } as unknown as Engine;
      const activeHandle = createEngineStreamingHandle(activeEngine, 'voice-1');
      await expect(activeHandle.finalize()).rejects.toThrow('boom');
    } finally {
      process.removeListener('unhandledRejection', onUnhandled);
      warnSpy.mockRestore();
    }
  });

  it('makes finalize() idempotent across sequential and concurrent calls', async () => {
    const handle = createEngineStreamingHandle(engine, 'voice-1');
    handle.appendText('Hello world.');

    await Promise.all([handle.finalize(), handle.finalize()]);
    await handle.finalize();

    const [stream] = __getCreatedStreams();
    expect(stream!.append).toHaveBeenCalledTimes(1);
    expect(stream!.append).toHaveBeenCalledWith('Hello world.');
    expect(stream!.finalize).toHaveBeenCalledTimes(1);
  });

  it('ignores appendText() after finalize()', async () => {
    let releaseLoad!: () => void;
    const loadGate = new Promise<void>(resolve => {
      releaseLoad = resolve;
    });
    const deferredEngine = {
      id: 'kokoro',
      loadInto: jest.fn(() => loadGate),
    } as unknown as Engine;

    const handle = createEngineStreamingHandle(deferredEngine, 'voice-1');
    handle.appendText('First sentence.');
    const finPromise = handle.finalize();
    // Late chunk before acquire resolves must be ignored.
    handle.appendText('Late before acquire.');

    releaseLoad();
    await finPromise;

    // Late chunk after acquire resolves must also be ignored.
    handle.appendText('Late after finalize.');

    const [stream] = __getCreatedStreams();
    expect(stream!.append).toHaveBeenCalledTimes(1);
    expect(stream!.append).toHaveBeenCalledWith('First sentence.');
    expect(stream!.finalize).toHaveBeenCalledTimes(1);
  });

  it('does not call stream.finalize() when cancel() runs after stream creation while finalize() awaits ready', async () => {
    let releaseLoad!: () => void;
    const loadGate = new Promise<void>(resolve => {
      releaseLoad = resolve;
    });
    const deferredEngine = {
      id: 'kokoro',
      loadInto: jest.fn(() => loadGate),
    } as unknown as Engine;

    let cancelPromise: Promise<void> | undefined;
    const origImpl = (
      Speech.createSpeechStream as jest.Mock
    ).getMockImplementation();
    (Speech.createSpeechStream as jest.Mock).mockImplementationOnce(
      (voiceId?: string, opts?: Record<string, unknown>) => {
        const created = origImpl!(voiceId, opts);
        // Schedule cancel right after `stream` is assigned, before `await ready` in finalize() resumes.
        Promise.resolve().then(() => {
          cancelPromise = handle.cancel();
        });
        return created;
      },
    );

    const handle = createEngineStreamingHandle(deferredEngine, 'voice-1');
    handle.appendText('Hello.');
    const finPromise = handle.finalize();

    releaseLoad();
    await finPromise;
    await cancelPromise;

    const [stream] = __getCreatedStreams();
    expect(stream!.cancel).toHaveBeenCalledTimes(1);
    expect(stream!.finalize).not.toHaveBeenCalled();
  });

  it('still allows cancel() to stop playback after finalize() has started', async () => {
    let finishPlayback!: () => void;
    const playbackGate = new Promise<void>(resolve => {
      finishPlayback = resolve;
    });
    const origImpl = (
      Speech.createSpeechStream as jest.Mock
    ).getMockImplementation();
    (Speech.createSpeechStream as jest.Mock).mockImplementationOnce(
      (voiceId?: string, opts?: Record<string, unknown>) => {
        const created = origImpl!(voiceId, opts);
        created.finalize.mockImplementation(() => playbackGate);
        return created;
      },
    );

    const handle = createEngineStreamingHandle(engine, 'voice-1');
    const finPromise = handle.finalize();
    await waitFor(() => expect(__getCreatedStreams()).toHaveLength(1));
    await waitFor(() =>
      expect(__getCreatedStreams()[0]!.finalize).toHaveBeenCalledTimes(1),
    );

    await handle.cancel();
    expect(__getCreatedStreams()[0]!.cancel).toHaveBeenCalledTimes(1);

    finishPlayback();
    await finPromise;
  });

  it('skips acquire and engine load when isStopped turns true while waiting', async () => {
    let release!: () => void;
    let stopped = false;
    const waitEngine = {
      id: 'kokoro',
      loadInto: jest.fn().mockResolvedValue(undefined),
    } as unknown as Engine;

    const handle = createEngineStreamingHandle(
      waitEngine,
      'voice-1',
      {isStopped: () => stopped},
      new Promise<void>(resolve => {
        release = resolve;
      }),
    );

    stopped = true;
    handle.appendText('Should not speak.');
    release();
    await handle.finalize();

    expect(waitEngine.loadInto).not.toHaveBeenCalled();
    expect(__getCreatedStreams()).toHaveLength(0);
  });

  it('does not append or finalize the stream once isStopped turns true after stream creation', async () => {
    let releaseLoad!: () => void;
    const loadGate = new Promise<void>(resolve => {
      releaseLoad = resolve;
    });
    let stopped = false;
    const deferredEngine = {
      id: 'kokoro',
      loadInto: jest.fn(() => loadGate),
    } as unknown as Engine;

    const origImpl = (
      Speech.createSpeechStream as jest.Mock
    ).getMockImplementation();
    (Speech.createSpeechStream as jest.Mock).mockImplementationOnce(
      (voiceId?: string, opts?: Record<string, unknown>) => {
        const created = origImpl!(voiceId, opts);
        Promise.resolve().then(() => {
          stopped = true;
        });
        return created;
      },
    );

    const handle = createEngineStreamingHandle(deferredEngine, 'voice-1', {
      isStopped: () => stopped,
    });
    handle.appendText('Hello.');
    const finPromise = handle.finalize();

    releaseLoad();
    await finPromise;
    handle.appendText('After stop.');

    const [stream] = __getCreatedStreams();
    expect(stream!.append).toHaveBeenCalledTimes(1);
    expect(stream!.finalize).not.toHaveBeenCalled();
  });
});
