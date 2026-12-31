jest.unmock('../../store');
import {runInAction} from 'mobx';
import {Alert} from 'react-native';
import * as RNFS from '@dr.pogodin/react-native-fs';

import {createModel} from '../../../jest/fixtures/models';
import {downloadManager} from '../../services/downloads';
import {t} from '../../locales';
import {
  HuggingFaceModel,
  Model,
  ModelFile,
  ModelOrigin,
  ModelType,
} from '../../utils/types';
import {modelStore, uiStore} from '..';

jest.mock('../../services/downloads', () => ({
  DownloadCancelledError: class extends Error {},
  downloadManager: {
    activeJobs: [],
    isDownloading: jest.fn(),
    getDownloadProgress: jest.fn(),
    startDownload: jest.fn(),
    cancelDownload: jest.fn(),
    setCallbacks: jest.fn(),
    setCallbacksFor: jest.fn(),
    syncWithActiveDownloads: jest.fn(),
  },
}));

jest.mock('../../services/deviceRules/rules', () => ({
  fetchRules: jest.fn().mockResolvedValue(null),
}));

const manager = downloadManager as jest.Mocked<typeof downloadManager>;

const REPO = 'author/seer';

const file = (rfilename: string, more: Partial<ModelFile> = {}): ModelFile => ({
  rfilename,
  size: 1e9,
  url: `https://huggingface.co/${REPO}/resolve/main/${rfilename}`,
  ...more,
});

const chat = file('seer-Q4_K_M.gguf');
const projectorF16 = file('mmproj-seer-f16.gguf');
const projectorQ8 = file('mmproj-seer-q8_0.gguf');

const hubModel = (siblings: ModelFile[]) =>
  ({
    id: REPO,
    model_id: REPO,
    author: 'author',
    url: `https://huggingface.co/${REPO}`,
    siblings,
  }) as HuggingFaceModel;

const visionRepo = hubModel([chat, projectorF16, projectorQ8]);

const record = (id: string) => modelStore.models.find(m => m.id === id);
const startedIds = () => manager.startDownload.mock.calls.map(([m]) => m.id);

describe('ModelStore downloads', () => {
  let alertSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation();
    jest.spyOn(console, 'error').mockImplementation();
    jest.spyOn(console, 'warn').mockImplementation();
    (RNFS.exists as jest.Mock).mockResolvedValue(false);
    manager.isDownloading.mockReset().mockReturnValue(false);
    manager.startDownload.mockReset().mockResolvedValue(undefined);
    runInAction(() => {
      modelStore.models = [];
      modelStore.downloadError = null;
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  const download = async (
    ...args: Parameters<typeof modelStore.downloadHFModel>
  ) => {
    const done = modelStore.downloadHFModel(...args);
    await jest.runAllTimersAsync();
    await done;
  };

  const expectRefused = (message: string) => {
    expect(alertSpy).toHaveBeenCalledWith(
      uiStore.l10n.errors.downloadSetupFailedTitle,
      t(uiStore.l10n.errors.downloadSetupFailedMessage, {message}),
    );
    expect(modelStore.models).toEqual([]);
    expect(manager.startDownload).not.toHaveBeenCalled();
  };

  describe('from Hugging Face', () => {
    it('refuses a projector picked as a chat model', async () => {
      await download(visionRepo, projectorF16);

      expectRefused(
        'mmproj-seer-f16.gguf is a helper add-on (projector), not a standalone chat model.',
      );
    });

    it('refuses a split model with a missing part', async () => {
      const part = file('seer-00001-of-00002.gguf', {
        splitParts: [
          file('seer-00001-of-00002.gguf'),
          file('seer-00002-of-00002.gguf'),
        ] as ModelFile['splitParts'],
        isCompleteSplit: false,
      });

      await download(hubModel([part]), part);

      expectRefused(
        'seer-00001-of-00002.gguf is missing split parts and cannot be downloaded completely.',
      );
    });

    it.each([projectorF16, projectorQ8])(
      'downloads the chosen projector $rfilename with the chat file',
      async projector => {
        const projectionModelId = `${REPO}/${projector.rfilename}`;

        await download(visionRepo, chat, {
          enableVision: true,
          projectionModelId,
        });

        expect(startedIds()).toEqual([
          `${REPO}/${chat.rfilename}`,
          projectionModelId,
        ]);
      },
    );

    it('keeps its own choice when the chosen projector is not in the repository', async () => {
      await download(visionRepo, chat, {
        enableVision: true,
        projectionModelId: `${REPO}/mmproj-gone.gguf`,
      });

      const {defaultProjectionModel} = record(`${REPO}/${chat.rfilename}`)!;
      expect([
        `${REPO}/${projectorF16.rfilename}`,
        `${REPO}/${projectorQ8.rfilename}`,
      ]).toContain(defaultProjectionModel);
      expect(startedIds()).toEqual([
        `${REPO}/${chat.rfilename}`,
        defaultProjectionModel,
      ]);
    });

    it('downloads only the chat file when vision is off', async () => {
      await download(visionRepo, chat, {enableVision: false});

      expect(startedIds()).toEqual([`${REPO}/${chat.rfilename}`]);
    });
  });

  describe('a projector that fails to start', () => {
    it('does not fail the chat model', async () => {
      const projector = createModel({
        id: `${REPO}/${projectorF16.rfilename}`,
        filename: projectorF16.rfilename,
        origin: ModelOrigin.HF,
        modelType: ModelType.PROJECTION,
        downloadUrl: projectorF16.url,
      }) as Model;
      const vision = createModel({
        id: `${REPO}/${chat.rfilename}`,
        filename: chat.rfilename,
        origin: ModelOrigin.HF,
        downloadUrl: chat.url,
        supportsMultimodal: true,
        defaultProjectionModel: projector.id,
      }) as Model;
      runInAction(() => {
        modelStore.models = [vision, projector];
      });
      manager.startDownload.mockImplementation(async model => {
        if (model.id === projector.id) {
          throw new Error('no space');
        }
      });

      await expect(
        modelStore.checkSpaceAndDownload(vision.id),
      ).resolves.toBeUndefined();

      expect(startedIds()).toEqual([vision.id, projector.id]);
      expect(modelStore.downloadError?.metadata?.modelId).toBe(projector.id);
    });
  });

  it('reads the state of a download from the download manager', () => {
    manager.isDownloading.mockImplementation(id => id === 'busy');
    manager.getDownloadProgress.mockImplementation(id =>
      id === 'busy' ? 42 : 0,
    );

    expect(modelStore.isDownloading('busy')).toBe(true);
    expect(modelStore.isDownloading('idle')).toBe(false);
    expect(modelStore.getDownloadProgress('busy')).toBe(42);
    expect(modelStore.getDownloadProgress('idle')).toBe(0);
  });
});
