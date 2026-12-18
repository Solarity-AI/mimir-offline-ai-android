jest.unmock('../../store');

import {runInAction} from 'mobx';
import {NativeEventEmitter, Platform} from 'react-native';
import * as RNFS from '@dr.pogodin/react-native-fs';

import {modelStore} from '..';
import NativeModelFolder from '../../specs/NativeModelFolder';
import {modelFolderRoot, sidecarPathFor} from '../../services/modelFolder';
import {Model, ModelOrigin} from '../../utils/types';
import {createModel} from '../../../jest/fixtures/models';

const makeHfModel = (overrides: Partial<Model> = {}): Model =>
  createModel({
    id: 'org/repo/model-q4_k_m.gguf',
    author: 'org',
    repo: 'repo',
    name: 'Test Model',
    filename: 'model-q4_k_m.gguf',
    origin: ModelOrigin.HF,
    isLocal: false,
    isDownloaded: true,
    size: 1024,
    ...overrides,
  });

describe('ModelStore visible models folder', () => {
  const originalOS = Platform.OS;
  const originalVersion = Platform.Version;

  beforeEach(() => {
    jest.clearAllMocks();
    (NativeEventEmitter.prototype.addListener as jest.Mock).mockReturnValue({
      remove: jest.fn(),
    });
    Object.defineProperty(Platform, 'OS', {
      value: 'android',
      configurable: true,
    });
    Object.defineProperty(Platform, 'Version', {
      value: 35,
      configurable: true,
    });
    runInAction(() => {
      modelStore.models = [];
      modelStore.activeModelId = undefined;
      modelStore.modelFolder = {
        folderGranted: false,
        busy: false,
        totalBytes: 0,
        modelCount: 0,
        flagged: [],
      };
    });
  });

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', {
      value: originalOS,
      configurable: true,
    });
    Object.defineProperty(Platform, 'Version', {
      value: originalVersion,
      configurable: true,
    });
  });

  it('resolves new HF downloads to the visible folder on Android 11+', async () => {
    (RNFS.exists as jest.Mock).mockResolvedValue(false);
    const model = makeHfModel({isDownloaded: false});

    const fullPath = await modelStore.getModelFullPath(model);
    expect(fullPath).toBe(`${modelFolderRoot()}/hf/org/repo/model-q4_k_m.gguf`);
  });

  it('keeps resolving to an unmigrated private file until migration completes', async () => {
    const privatePath = `${RNFS.DocumentDirectoryPath}/models/hf/org/repo/model-q4_k_m.gguf`;
    (RNFS.exists as jest.Mock).mockImplementation(
      async (p: string) => p === privatePath,
    );
    const model = makeHfModel();

    const fullPath = await modelStore.getModelFullPath(model);
    expect(fullPath).toBe(privatePath);
  });

  it('writes and indexes a sidecar next to a model in the visible folder', async () => {
    const visiblePath = `${modelFolderRoot()}/hf/org/repo/model-q4_k_m.gguf`;
    const sidecarPath = sidecarPathFor(visiblePath);
    (RNFS.exists as jest.Mock).mockResolvedValue(false);
    (RNFS.stat as jest.Mock).mockResolvedValue({size: 4096});
    (RNFS.writeFile as jest.Mock).mockResolvedValue(undefined);
    const model = makeHfModel();

    await modelStore.writeModelSidecar(model, visiblePath);

    expect(RNFS.writeFile).toHaveBeenCalledWith(
      sidecarPath,
      expect.stringContaining('"format": "mimir-model-sidecar"'),
      'utf8',
    );
    expect(NativeModelFolder.indexFiles).toHaveBeenCalledWith([sidecarPath]);
  });

  it('removes the sidecar and updates MediaStore when deleting a visible model', async () => {
    const visiblePath = `${modelFolderRoot()}/local/custom.gguf`;
    const sidecarPath = sidecarPathFor(visiblePath);
    (RNFS.exists as jest.Mock).mockResolvedValue(true);

    await modelStore.removeModelSidecar(visiblePath);

    expect(RNFS.unlink).toHaveBeenCalledWith(sidecarPath);
    expect(NativeModelFolder.indexFiles).toHaveBeenCalledWith([
      visiblePath,
      sidecarPath,
    ]);
  });

  it('migrates idle downloaded private models and skips busy ones', async () => {
    const priv1 = `${RNFS.DocumentDirectoryPath}/models/hf/org/repo/m1.gguf`;
    const vis1 = `${modelFolderRoot()}/hf/org/repo/m1.gguf`;
    const priv2 = `${RNFS.DocumentDirectoryPath}/models/hf/org/repo/m2.gguf`;

    const idleModel = makeHfModel({
      id: 'org/repo/m1.gguf',
      filename: 'm1.gguf',
    });
    const activeModel = makeHfModel({
      id: 'org/repo/m2.gguf',
      filename: 'm2.gguf',
    });

    runInAction(() => {
      modelStore.models = [idleModel, activeModel];
      modelStore.activeModelId = activeModel.id;
    });

    (RNFS.exists as jest.Mock).mockImplementation(
      async (p: string) => p === priv1 || p === priv2,
    );
    (RNFS.stat as jest.Mock).mockResolvedValue({size: 1024});
    (NativeModelFolder.migrateModels as jest.Mock).mockResolvedValueOnce([
      {source: priv1, destination: vis1, status: 'moved'},
    ]);

    await modelStore.migrateModelsToVisibleFolder();

    expect(NativeModelFolder.migrateModels).toHaveBeenCalledWith([
      {source: priv1, destination: vis1},
    ]);
    expect(modelStore.modelFolder.lastMigration).toEqual({
      moved: 1,
      waiting: 1,
    });
  });

  it('reports byte progress, keeps an interrupted file and finishes only once on retry', async () => {
    const source = `${RNFS.DocumentDirectoryPath}/models/hf/org/repo/model-q4_k_m.gguf`;
    const destination = `${modelFolderRoot()}/hf/org/repo/model-q4_k_m.gguf`;
    const files = new Set([source]);
    (RNFS.exists as jest.Mock).mockImplementation(async path =>
      files.has(path),
    );
    (RNFS.stat as jest.Mock).mockResolvedValue({size: 1024});
    runInAction(() => {
      modelStore.models = [makeHfModel()];
    });
    (NativeModelFolder.migrateModels as jest.Mock)
      .mockImplementationOnce(async () => {
        const emit = (
          NativeEventEmitter.prototype.addListener as jest.Mock
        ).mock.calls.find(([name]) => name === 'onModelFolderProgress')[1];
        emit({
          phase: 'migrate',
          index: 0,
          total: 1,
          name: 'model-q4_k_m.gguf',
          bytes: 512,
          totalBytes: 1024,
        });
        expect(modelStore.modelFolder.progress).toMatchObject({
          bytes: 512,
          totalBytes: 1024,
        });
        throw new Error('interrupted');
      })
      .mockImplementationOnce(async () => {
        files.add(destination);
        files.delete(source);
        return [{source, destination, status: 'moved'}];
      });
    await expect(modelStore.migrateModelsToVisibleFolder()).rejects.toThrow(
      'interrupted',
    );
    expect(modelStore.modelFolder.busy).toBe(false);
    expect(modelStore.modelFolder.progress).toBeUndefined();
    expect(await modelStore.getModelFullPath(modelStore.models[0])).toBe(
      source,
    );
    await modelStore.migrateModelsToVisibleFolder();
    await modelStore.migrateModelsToVisibleFolder();
    expect(await modelStore.getModelFullPath(modelStore.models[0])).toBe(
      destination,
    );
    expect(NativeModelFolder.migrateModels).toHaveBeenCalledTimes(2);
    expect(files).toEqual(new Set([destination]));
  });

  it('rescans the visible folder, flags broken files and prevents checkFileExists from admitting them', async () => {
    const goodPath = `${modelFolderRoot()}/local/good.gguf`;
    const badPath = `${modelFolderRoot()}/local/broken.gguf`;

    const brokenModel = makeHfModel({
      id: 'local-broken',
      origin: ModelOrigin.LOCAL,
      isLocal: true,
      fullPath: badPath,
      filename: 'broken.gguf',
    });
    runInAction(() => {
      modelStore.models = [brokenModel];
    });

    (NativeModelFolder.getInfo as jest.Mock).mockResolvedValueOnce({
      supported: true,
      path: modelFolderRoot(),
      relativePath: 'Download/Mimir/models',
      folderGranted: false,
    });
    (NativeModelFolder.scanFolder as jest.Mock).mockResolvedValueOnce([
      {path: goodPath, size: 2048, status: 'ok'},
      {path: badPath, size: 128, status: 'not-model'},
    ]);
    (RNFS.exists as jest.Mock).mockImplementation(
      async (p: string) => p === goodPath || p === badPath,
    );

    const originalAddLocalModel = modelStore.addLocalModel;
    const addMock = jest.fn().mockResolvedValue(undefined);
    modelStore.addLocalModel = addMock;

    try {
      await modelStore.rescanModelFolder({
        fullCheck: true,
        importForeign: false,
      });

      expect(addMock).toHaveBeenCalledWith(goodPath, undefined);
      expect(modelStore.modelFolder.modelCount).toBe(1);
      expect(modelStore.modelFolder.totalBytes).toBe(2048);
      expect(modelStore.modelFolder.flagged).toEqual([
        {
          path: badPath,
          name: 'broken.gguf',
          status: 'not-model',
          error: undefined,
        },
      ]);

      await modelStore.checkFileExists(brokenModel);
      expect(brokenModel.isDownloaded).toBe(false);
    } finally {
      modelStore.addLocalModel = originalAddLocalModel;
    }
  });

  it('keeps the computed file digest when a copied model is renamed', async () => {
    const path = `${modelFolderRoot()}/renamed.gguf`;
    const sha256 = 'a'.repeat(64);
    (NativeModelFolder.getInfo as jest.Mock).mockResolvedValueOnce({
      folderGranted: true,
      modelsFolderGranted: true,
    });
    (NativeModelFolder.importFromFolder as jest.Mock).mockResolvedValueOnce([
      {path, size: 2048, sha256, status: 'imported'},
    ]);
    (NativeModelFolder.scanFolder as jest.Mock).mockResolvedValueOnce([
      {path, size: 2048, status: 'ok'},
    ]);
    (RNFS.exists as jest.Mock).mockResolvedValue(true);
    (RNFS.stat as jest.Mock).mockResolvedValue({size: 2048});
    await modelStore.rescanModelFolder({importForeign: 'models'});
    expect(modelStore.models).toHaveLength(1);
    expect(modelStore.models[0].hash).toBe(sha256);
  });

  it.each([true, false])(
    'only auto-imports copied files from an exact models grant (%s)',
    async exact => {
      (NativeModelFolder.getInfo as jest.Mock).mockResolvedValueOnce({
        supported: true,
        path: modelFolderRoot(),
        relativePath: 'Download/Mimir/models',
        folderGranted: true,
        modelsFolderGranted: exact,
      });
      (NativeModelFolder.scanFolder as jest.Mock).mockResolvedValueOnce([]);
      (NativeModelFolder.importFromFolder as jest.Mock).mockResolvedValue([]);
      await modelStore.rescanModelFolder({importForeign: 'models'});
      expect(NativeModelFolder.importFromFolder).toHaveBeenCalledTimes(
        exact ? 1 : 0,
      );
    },
  );

  it('delegates openModelFolder, grantModelFolder and shareModelFile to the native module', async () => {
    const visiblePath = `${modelFolderRoot()}/hf/org/repo/model-q4_k_m.gguf`;
    (RNFS.exists as jest.Mock).mockImplementation(
      async (p: string) => p === visiblePath,
    );
    const model = makeHfModel();

    expect(await modelStore.openModelFolder()).toBe(true);
    expect(NativeModelFolder.openFolder).toHaveBeenCalledTimes(1);

    (NativeModelFolder.pickFolder as jest.Mock).mockResolvedValueOnce(true);
    expect(await modelStore.grantModelFolder()).toBe(true);
    expect(modelStore.modelFolder.folderGranted).toBe(true);

    expect(await modelStore.shareModelFile(model)).toBe(true);
    expect(NativeModelFolder.shareFile).toHaveBeenCalledWith(
      visiblePath,
      model.name,
    );
  });
});
