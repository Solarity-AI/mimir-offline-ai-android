jest.unmock('../../store');
import {initLlama} from 'llama.rn';
import {runInAction} from 'mobx';
import {Alert} from 'react-native';
import DeviceInfo from 'react-native-device-info';

import {createModel} from '../../../jest/fixtures/models';
import NativeHardwareInfo from '../../specs/NativeHardwareInfo';
import {GGUF_METADATA_VERSION} from '../../utils/memoryEstimator';
import {STORAGE_RESERVE_BYTES} from '../../utils/modelStorage';
import {Model, ModelOrigin} from '../../utils/types';
import {modelStore, uiStore} from '..';

jest.mock('../../services/deviceRules/rules', () => ({
  fetchRules: jest.fn().mockResolvedValue(null),
}));

const GB = 1e9;

const model = createModel({
  id: 'author/repo/target.gguf',
  name: 'target',
  isDownloaded: true,
  isLocal: true,
  origin: ModelOrigin.LOCAL,
  fullPath: '/path/to/target.gguf',
  size: 1 * GB,
  ggufMetadata: {
    architecture: 'llama',
    n_layers: 1,
    n_embd: 1024,
    n_head: 1,
    n_head_kv: 1,
    n_vocab: 1,
    n_embd_head_k: 1,
    n_embd_head_v: 1,
    metadataVersion: GGUF_METADATA_VERSION,
  },
}) as Model;

describe('load storage check', () => {
  let alertSpy: jest.SpyInstance;
  const freeDisk = DeviceInfo.getFreeDiskStorage as jest.Mock;

  const answerAlert = (button: 0 | 1) =>
    alertSpy.mockImplementation((_title, _message, buttons) =>
      buttons?.[button]?.onPress?.(),
    );

  beforeEach(() => {
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation();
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
    (initLlama as jest.Mock).mockClear().mockResolvedValue({
      release: jest.fn().mockResolvedValue(undefined),
      isMultimodalEnabled: jest.fn().mockResolvedValue(false),
    });
    runInAction(() => {
      modelStore.models = [model];
      modelStore.largestSuccessfulLoad = 3 * GB;
      modelStore.availableMemoryCeiling = 3 * GB;
    });
  });

  afterEach(async () => {
    await modelStore.releaseContext(true);
    jest.restoreAllMocks();
    freeDisk.mockReset().mockResolvedValue(8 * GB);
  });

  it('asks before loading on a nearly full phone and stops on Cancel', async () => {
    freeDisk.mockResolvedValue(120e6);
    answerAlert(0);

    await expect(modelStore.initContext(model)).rejects.toThrow(
      'Model loading cancelled by user',
    );

    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy).toHaveBeenCalledWith(
      uiStore.l10n.storage.lowAtLoadTitle,
      expect.stringContaining('120 MB'),
      expect.any(Array),
    );
    expect(initLlama).not.toHaveBeenCalled();
    expect(modelStore.isContextLoading).toBe(false);
  });

  it('loads on a nearly full phone after Continue', async () => {
    freeDisk.mockResolvedValue(0);
    answerAlert(1);

    await modelStore.initContext(model);

    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(initLlama).toHaveBeenCalledTimes(1);
  });

  it('reads the free space again for each load', async () => {
    freeDisk.mockResolvedValue(STORAGE_RESERVE_BYTES);
    await modelStore.initContext(model);
    expect(alertSpy).not.toHaveBeenCalled();
    await modelStore.releaseContext(true);

    freeDisk.mockResolvedValue(STORAGE_RESERVE_BYTES - 1);
    answerAlert(1);
    await modelStore.initContext(model);

    expect(alertSpy).toHaveBeenCalledTimes(1);
  });

  it('does not ask again for the model that is already loaded', async () => {
    freeDisk.mockResolvedValue(8 * GB);
    await modelStore.initContext(model);
    freeDisk.mockResolvedValue(0);

    await modelStore.initContext(model);

    expect(alertSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['-1', () => freeDisk.mockResolvedValue(-1)],
    ['an error', () => freeDisk.mockRejectedValue(new Error('no stat'))],
  ])(
    'loads without asking when the free space reads as %s',
    async (_n, arm) => {
      arm();

      await modelStore.initContext(model);

      expect(alertSpy).not.toHaveBeenCalled();
      expect(initLlama).toHaveBeenCalledTimes(1);
    },
  );
});
