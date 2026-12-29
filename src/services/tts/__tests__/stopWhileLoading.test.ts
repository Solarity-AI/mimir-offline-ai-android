import Speech from '@pocketpalai/react-native-speech';

import {KittenEngine} from '../engines/kitten';
import {KokoroEngine} from '../engines/kokoro';
import {PhononEngine} from '../engines/phonon';
import {SupertonicEngine} from '../engines/supertonic';
import {SystemEngine} from '../engines/system';
import {ttsRuntime} from '../runtime';
import type {Engine, Voice} from '../types';

import {
  __getCreatedStreams,
  __resetCreatedStreams,
} from '../../../../__mocks__/external/@pocketpalai/react-native-speech';

const flush = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise(r => setImmediate(r));
  }
};

/** Every text that reached the speech library, by either path. */
const spoken = (): string[] => [
  ...(Speech.speak as jest.Mock).mock.calls.map(([text]) => text),
  ...__getCreatedStreams().flatMap(stream =>
    stream.append.mock.calls.map(([text]) => text),
  ),
];

const engines: [string, () => Engine][] = [
  ['system', () => new SystemEngine()],
  ['kokoro', () => new KokoroEngine()],
  ['kitten', () => new KittenEngine()],
  ['phonon', () => new PhononEngine()],
  ['supertonic', () => new SupertonicEngine()],
];

describe.each(engines)('stop while the %s voice loads', (id, create) => {
  const voice = {id: 'v1', name: 'V1', engine: id, language: 'en'} as Voice;
  let engine: Engine;
  let finishLoading: () => void;

  beforeEach(() => {
    jest.clearAllMocks();
    __resetCreatedStreams();
    ttsRuntime._resetForTests();
    engine = create();
    jest.spyOn(engine, 'isInstalled').mockResolvedValue(true);
    jest.spyOn(engine, 'loadInto').mockReturnValue(
      new Promise<void>(resolve => {
        finishLoading = resolve;
      }),
    );
  });

  it('never speaks the stopped text', async () => {
    const playing = engine.play('old', voice);
    await flush();
    expect(engine.loadInto).toHaveBeenCalledTimes(1);

    await engine.stop();
    finishLoading();
    await playing;

    expect(spoken()).toEqual([]);
  });

  it('never speaks when stopped before the loading starts', async () => {
    const playing = engine.play('old', voice);
    await engine.stop();
    await flush();
    finishLoading();
    await playing;

    expect(spoken()).toEqual([]);
  });

  it('skips loading the voice when stopped before loading starts', async () => {
    const playing = engine.play('old', voice);
    await engine.stop();
    await flush();
    try {
      expect(engine.loadInto).not.toHaveBeenCalled();
    } finally {
      finishLoading();
      await playing;
    }

    expect(spoken()).toEqual([]);
  });

  it('speaks only the text played after the stop', async () => {
    const first = engine.play('old', voice);
    await flush();
    await engine.stop();
    const second = engine.play('new', voice);
    finishLoading();
    await Promise.all([first, second]);

    expect(spoken()).toEqual(['new']);
  });

  it('speaks when nothing stops it', async () => {
    const playing = engine.play('text', voice);
    await flush();
    finishLoading();
    await playing;

    expect(spoken()).toEqual(['text']);
  });
});
