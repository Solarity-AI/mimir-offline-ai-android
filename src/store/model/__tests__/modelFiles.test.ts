import {autorun} from 'mobx';

jest.unmock('../../../store');

import {modelStore, type ModelStore} from '../../ModelStore';
import * as catalog from '../catalog';
import * as download from '../download';
import * as folder from '../folder';
import * as load from '../load';
import * as memory from '../memory';
import * as projection from '../projection';
import {ModelOrigin, ModelType, type Model} from '../../../utils/types';

type AnyFunction = (...args: unknown[]) => unknown;

const FILES = {catalog, download, folder, load, memory, projection};
const store = modelStore as unknown as Record<string, AnyFunction>;

const moved = Object.entries(FILES).flatMap(([file, functions]) =>
  Object.keys(functions)
    .filter(name => typeof store[name] === 'function')
    .map(name => ({file: file as keyof typeof FILES, name})),
);

// They need nothing from the store.
const WITHOUT_STORE = [
  'openModelFolder',
  'checkLastLoadCrash',
  'unverifiedMemory',
  'checkStorageAndConfirm',
];

const model = (id: string, rest: Partial<Model> = {}) =>
  ({id, name: id, origin: ModelOrigin.HF, ...rest}) as Model;

const storeWith = (state: Partial<ModelStore>) => state as ModelStore;

describe('the store passes each call on to its file', () => {
  afterEach(() => jest.restoreAllMocks());

  it('covers every file', () => {
    expect(new Set(moved.map(entry => entry.file)).size).toBe(6);
  });

  it.each(moved)('$file.$name', ({file, name}) => {
    const functions = FILES[file] as unknown as Record<string, AnyFunction>;
    const required = functions[name].length;
    const answer = {};
    const target = jest.spyOn(functions, name).mockReturnValue(answer);
    const given = Array.from({length: 8}, (_, i) => `argument ${i}`);

    expect(store[name](...given)).toBe(answer);

    const received = [...target.mock.calls[0]];
    expect(received.length).toBeGreaterThanOrEqual(required);
    if (!WITHOUT_STORE.includes(name)) {
      expect(received.shift()).toBe(modelStore);
    }
    // All of them, in their order.
    expect(received).toEqual(given.slice(0, received.length));
  });
});

describe('the files work on the store they are given', () => {
  it('catalog renames only the chosen model', () => {
    const given = storeWith({models: [model('a'), model('b')]});

    catalog.updateModelName(given, 'b', 'New name');

    expect(given.models.map(m => m.name)).toEqual(['a', 'New name']);
  });

  it('projection finds the chat models that use a vision file', () => {
    const vision = model('vision', {modelType: ModelType.PROJECTION});
    const user = model('user', {
      supportsMultimodal: true,
      defaultProjectionModel: 'vision',
    });
    const given = storeWith({models: [vision, user, model('other')]});

    expect(projection.getLLMsUsingProjectionModel(given, 'vision')).toEqual([
      user,
    ]);
  });

  it('download retries the model that failed', () => {
    const checkSpaceAndDownload = jest.fn();
    const clearDownloadError = jest.fn();
    const given = storeWith({
      models: [model('a'), model('b')],
      downloadError: {metadata: {modelId: 'b'}} as ModelStore['downloadError'],
      checkSpaceAndDownload,
      clearDownloadError,
    });

    download.retryDownload(given);

    expect(clearDownloadError).toHaveBeenCalledTimes(1);
    expect(checkSpaceAndDownload.mock.calls).toEqual([['b']]);
  });

  it('load counts a load as running until it ends', () => {
    const given = storeWith({loadsInFlight: new Set()});

    const end = load.beginLoad(given);
    expect(given.loadsInFlight.size).toBe(1);

    end();
    expect(given.loadsInFlight.size).toBe(0);
  });
});

it('a reader of 1 field does not run again when another one changes', () => {
  const read = jest.fn(() => modelStore.downloadError);
  const stop = autorun(read);

  modelStore.setNBatch(modelStore.contextInitParams.n_batch + 1);
  expect(read).toHaveBeenCalledTimes(1);

  stop();
});
