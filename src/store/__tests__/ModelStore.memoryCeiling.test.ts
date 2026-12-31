jest.unmock('../../store');
import {runInAction} from 'mobx';
import {Platform} from 'react-native';
import DeviceInfo from 'react-native-device-info';

import {check, proposeChat} from '../../services/memory';
import NativeHardwareInfo from '../../specs/NativeHardwareInfo';
import {Model} from '../../utils/types';
import {createModel} from '../../../jest/fixtures/models';
import {modelStore} from '..';
import {MODEL_LIST_VERSION} from '../ModelStore';

jest.mock('../../services/downloads', () => ({
  DownloadCancelledError: class extends Error {},
  downloadManager: {
    isDownloading: jest.fn().mockReturnValue(false),
    startDownload: jest.fn(),
    cancelDownload: jest.fn(),
    setCallbacks: jest.fn(),
    setCallbacksFor: jest.fn(),
    syncWithActiveDownloads: jest.fn().mockResolvedValue(undefined),
  },
}));
jest.mock('../../services/deviceRules/rules', () => ({
  fetchRules: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../services/deviceRules/signals', () => ({
  readDeviceSignals: jest
    .fn()
    .mockResolvedValue({ramBytes: 11.2e9, socModel: 'SM8750'}),
}));

// Representative Galaxy S25 Ultra (12 GB) figures, not measured on a device:
// the total Android reports after kernel reservations, and the ~2 GB free
// figure the upstream #982 screenshot shows as "usable".
const S25_TOTAL = 11.2e9;
const S25_AVAIL = 2e9;
// min(60% of RAM, RAM - 1.2 GB) on that total.
const S25_LINE = 0.6 * S25_TOTAL;

// An 8B Q4_K_M file (Llama 3.1 8B Instruct), checked without GGUF metadata.
const llama8bQ4 = createModel({
  id: 'llama-3.1-8b-q4_k_m',
  size: 4.92e9,
  isDownloaded: true,
  ggufMetadata: undefined,
}) as Model;

const originalOS = Platform.OS;

const launch = async (ceiling: number | undefined) => {
  runInAction(() => {
    modelStore.models = [];
    modelStore.version = MODEL_LIST_VERSION;
    modelStore.availableMemoryCeiling = ceiling;
    modelStore.largestSuccessfulLoad = undefined;
  });
  await modelStore.initializeStore();
};

const total = {state: 'read', bytes: S25_TOTAL} as const;
const chat = () => ({chat: proposeChat(llama8bQ4)});

describe('ModelStore memory ceiling at launch (#17, upstream #982)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(S25_TOTAL);
    (NativeHardwareInfo.getAvailableMemory as jest.Mock).mockResolvedValue(
      S25_AVAIL,
    );
  });

  afterEach(() => {
    Platform.OS = originalOS;
    jest.restoreAllMocks();
  });

  describe('on Android', () => {
    beforeEach(() => {
      Platform.OS = 'android';
    });

    it('measures memory with the GPU off when emulator detection fails', async () => {
      const saved = modelStore.contextInitParams;
      try {
        runInAction(() => {
          modelStore.contextInitParams = {
            ...saved,
            no_gpu_devices: false,
            n_gpu_layers: 10,
          };
        });
        (DeviceInfo.isEmulator as jest.Mock).mockRejectedValueOnce(
          new Error('emulator query unavailable'),
        );

        await launch(undefined);

        expect(modelStore.contextInitParams).toMatchObject({
          no_gpu_devices: true,
          n_gpu_layers: 0,
        });
        expect(NativeHardwareInfo.getAvailableMemory).toHaveBeenCalled();
        expect(modelStore.availableMemoryCeiling).toBe(S25_LINE);
      } finally {
        runInAction(() => {
          modelStore.contextInitParams = saved;
        });
      }
    });

    it('heals a saved 2 GB ceiling to the total-RAM line and admits an 8B Q4', async () => {
      await launch(S25_AVAIL);

      expect(modelStore.availableMemoryCeiling).toBe(S25_LINE);
      expect(check(chat(), 'load', total)).toMatchObject({
        status: 'fits',
        fitBytes: S25_LINE,
      });
      expect(check(chat(), 'badge', total)).toMatchObject({status: 'fits'});
      // ChatView checks context sizes synchronously, before any total read.
      expect(check(chat(), 'context', {state: 'pending'})).toMatchObject({
        status: 'fits',
      });
    });

    it('raises a fresh install whose free-memory read is 2 GB', async () => {
      await launch(undefined);

      expect(NativeHardwareInfo.getAvailableMemory).toHaveBeenCalled();
      expect(modelStore.availableMemoryCeiling).toBe(S25_LINE);
    });

    it('keeps a ceiling already above the line', async () => {
      await launch(8e9);

      expect(modelStore.availableMemoryCeiling).toBe(8e9);
    });

    it('leaves the ceiling alone when the total read is a -1 sentinel', async () => {
      (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(-1);

      await launch(S25_AVAIL);

      expect(modelStore.availableMemoryCeiling).toBe(S25_AVAIL);
    });
  });

  it('keeps the iOS free-memory ceiling as it is', async () => {
    Platform.OS = 'ios';

    await launch(S25_AVAIL);

    expect(modelStore.availableMemoryCeiling).toBe(S25_AVAIL);
  });
});
