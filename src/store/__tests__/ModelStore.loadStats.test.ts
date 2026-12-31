jest.unmock('../../store');
import {initLlama} from 'llama.rn';
import {runInAction} from 'mobx';
import {makePersistable} from 'mobx-persist-store';
import DeviceInfo from 'react-native-device-info';

import {createModel} from '../../../jest/fixtures/models';
import NativeHardwareInfo from '../../specs/NativeHardwareInfo';
import {Model, ModelOrigin} from '../../utils/types';
import {modelStore, serverStore} from '..';

jest.mock('../../services/deviceRules/rules', () => ({
  fetchRules: jest.fn().mockResolvedValue(null),
}));

const GB = 1e9;
const model = createModel({
  id: 'author/seer/seer.gguf',
  name: 'seer',
  isDownloaded: true,
  origin: ModelOrigin.LOCAL,
  fullPath: '/path/to/seer.gguf',
  size: 1 * GB,
}) as Model;
const timings = {predicted_per_second: 12.5, predicted_n: 100};

// The stores are created once, on import: read this before mocks are cleared.
const savedProperties = (makePersistable as jest.Mock).mock.calls
  .map(([, options]) => options)
  .find(options => options.name === 'ModelStore').properties;

describe('ModelStore load stats', () => {
  const load = initLlama as jest.Mock;

  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation();
    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(8 * GB);
    (NativeHardwareInfo.getMemoryInfo as jest.Mock).mockResolvedValue({
      totalBytes: 8 * GB,
      availableBytes: 6.5 * GB,
      memAvailableBytes: 6.5 * GB,
      lowMemThresholdBytes: 256 * 1024 * 1024,
      lowMemory: false,
      processRssBytes: 150 * 1024 * 1024,
    });
    load.mockReset().mockImplementation(async () => ({
      id: 1,
      release: jest.fn().mockResolvedValue(undefined),
    }));
    runInAction(() => {
      modelStore.models = [{...model}];
      modelStore.loadStats = [];
      modelStore.largestSuccessfulLoad = 3 * GB;
      modelStore.availableMemoryCeiling = 3 * GB;
    });
  });

  afterEach(async () => {
    await modelStore.releaseContext(true);
    runInAction(() => {
      serverStore.servers = [];
      serverStore.userSelectedModels = [];
    });
    jest.restoreAllMocks();
  });

  it('saves the list with the other model settings', () => {
    expect(savedProperties).toContain('loadStats');
  });

  it('records a load with its settings and the speed of its answers', async () => {
    await modelStore.selectModel(modelStore.models[0]);
    modelStore.recordAnswerSpeed(timings);

    expect(modelStore.loadStats).toEqual([
      expect.objectContaining({
        modelId: model.id,
        backend: 'cpu',
        nCtx: load.mock.calls[0][0].n_ctx,
        nThreads: load.mock.calls[0][0].n_threads,
        loadMs: expect.any(Number),
        tokensPerSecond: 12.5,
        answers: 1,
      }),
    ]);
  });

  it('records nothing for a load that failed', async () => {
    load.mockRejectedValue(new Error('no memory'));
    await modelStore.selectModel(modelStore.models[0]).catch(() => {});

    expect(load).toHaveBeenCalled();
    expect(modelStore.loadStats).toEqual([]);
  });

  it('leaves out the speed of a model on a server', async () => {
    await modelStore.selectModel(modelStore.models[0]);
    runInAction(() => {
      serverStore.servers = [
        {id: 'srv-1', name: 'Server', url: 'http://localhost:1234'},
      ];
      serverStore.userSelectedModels = [
        {serverId: 'srv-1', remoteModelId: 'llama-7b'},
      ];
    });
    await modelStore.selectModel(modelStore.remoteModels[0]);
    modelStore.recordAnswerSpeed(timings);

    expect(modelStore.loadStats).toHaveLength(1);
    expect(modelStore.loadStats[0].answers).toBe(0);
  });

  it('forgets a deleted model', async () => {
    await modelStore.selectModel(modelStore.models[0]);
    expect(modelStore.loadStats).toHaveLength(1);
    await modelStore.deleteModel(modelStore.models[0]);

    expect(modelStore.loadStats).toEqual([]);
  });
});
