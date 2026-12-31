jest.unmock('../../store');
import {initLlama} from 'llama.rn';
import {runInAction} from 'mobx';
import {Alert} from 'react-native';
import DeviceInfo from 'react-native-device-info';

import {createModel} from '../../../jest/fixtures/models';
import NativeHardwareInfo from '../../specs/NativeHardwareInfo';
import {GGUF_METADATA_VERSION} from '../../utils/memoryEstimator';
import {Model, ModelOrigin, ModelType} from '../../utils/types';
import {modelStore, serverStore, uiStore} from '..';

jest.mock('../../services/deviceRules/rules', () => ({
  fetchRules: jest.fn().mockResolvedValue(null),
}));

const GB = 1e9;
const REMOTE_ID = 'srv-1/llama-7b';

const model = createModel({
  id: 'author/seer/seer.gguf',
  name: 'seer',
  isDownloaded: true,
  origin: ModelOrigin.LOCAL,
  fullPath: '/path/to/seer.gguf',
  size: 1 * GB,
  supportsMultimodal: true,
  visionEnabled: false,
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

const projector = createModel({
  id: 'author/seer/mmproj-seer.gguf',
  name: 'mmproj-seer',
  isDownloaded: true,
  origin: ModelOrigin.LOCAL,
  modelType: ModelType.PROJECTION,
  fullPath: '/path/to/mmproj-seer.gguf',
  size: 0.1 * GB,
}) as Model;

describe('ModelStore loading', () => {
  const load = initLlama as jest.Mock;
  let nextContextId = 1;
  let alertSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation();
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation();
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
      id: nextContextId++,
      release: jest.fn().mockResolvedValue(undefined),
      initMultimodal: jest.fn().mockResolvedValue(true),
      isMultimodalEnabled: jest.fn().mockResolvedValue(true),
      releaseMultimodal: jest.fn().mockResolvedValue(undefined),
    }));
    runInAction(() => {
      modelStore.models = [{...model}];
      modelStore.largestSuccessfulLoad = 3 * GB;
      modelStore.availableMemoryCeiling = 3 * GB;
      serverStore.servers = [
        {id: 'srv-1', name: 'Server', url: 'http://localhost:1234'},
      ];
      serverStore.userSelectedModels = [
        {serverId: 'srv-1', remoteModelId: 'llama-7b'},
      ];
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

  describe('selecting a model', () => {
    it('loads a model on the phone and names its context', async () => {
      expect(modelStore.contextId).toBeUndefined();

      await modelStore.selectModel(modelStore.models[0]);

      expect(load).toHaveBeenCalledTimes(1);
      expect(modelStore.activeModel?.id).toBe(model.id);
      expect(modelStore.contextId).toBe(String(modelStore.context!.id));
    });

    it('connects to a remote model without loading a file', async () => {
      await modelStore.selectModel(modelStore.remoteModels[0]);

      expect(load).not.toHaveBeenCalled();
      expect(modelStore.activeModel?.id).toBe(REMOTE_ID);
      expect(modelStore.contextId).toBe('remote-srv-1');
    });
  });

  describe('loading the active model again', () => {
    it('does nothing without an active model', async () => {
      await modelStore.reinitializeContext();

      expect(load).not.toHaveBeenCalled();
    });

    it('loads it after its context was released', async () => {
      await modelStore.selectModel(modelStore.models[0]);
      await modelStore.releaseContext();
      expect(modelStore.context).toBeUndefined();

      await modelStore.reinitializeContext();

      expect(load).toHaveBeenCalledTimes(2);
      expect(modelStore.context).toBeDefined();
    });
  });

  it('does not load a remote model that was active before a restart', async () => {
    runInAction(() => {
      modelStore.wasAutoReleased = true;
      modelStore.lastAutoReleasedModelId = REMOTE_ID;
    });

    await modelStore.checkAndReloadAutoReleasedModel();

    expect(load).not.toHaveBeenCalled();
    expect(modelStore.wasAutoReleased).toBe(false);
    expect(modelStore.lastAutoReleasedModelId).toBeUndefined();
  });

  describe('switching vision', () => {
    it('only saves the choice for a model that is not loaded', async () => {
      await modelStore.setModelVisionEnabled(model.id, true);

      expect(modelStore.models[0].visionEnabled).toBe(true);
      expect(load).not.toHaveBeenCalled();
    });

    it('ignores a text model', async () => {
      runInAction(() => {
        modelStore.models = [{...model, supportsMultimodal: false}];
      });

      await modelStore.setModelVisionEnabled(model.id, true);

      expect(modelStore.models[0].visionEnabled).toBe(false);
    });

    describe('for the loaded model', () => {
      beforeEach(async () => {
        runInAction(() => {
          modelStore.models = [
            {...model, defaultProjectionModel: projector.id},
            {...projector},
          ];
        });
        await modelStore.selectModel(modelStore.models[0]);
        load.mockClear();
      });

      it('asks nothing when the choice stays the same', async () => {
        await modelStore.setModelVisionEnabled(model.id, false);

        expect(alertSpy).not.toHaveBeenCalled();
      });

      it('goes back to the old choice when the user cancels the question', async () => {
        alertSpy.mockImplementation((_title, _message, buttons) =>
          buttons[0].onPress(),
        );

        await expect(
          modelStore.setModelVisionEnabled(model.id, true),
        ).rejects.toThrow('Model loading cancelled by user');

        expect(alertSpy).toHaveBeenCalledWith(
          uiStore.l10n.memory.alerts.multimodalWarningTitle,
          expect.any(String),
          expect.any(Array),
        );
        expect(modelStore.models[0].visionEnabled).toBe(false);
        expect(modelStore.context).toBeDefined();
      });
    });
  });
});
