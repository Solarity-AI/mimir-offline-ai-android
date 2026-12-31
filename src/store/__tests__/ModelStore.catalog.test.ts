jest.unmock('../../store');
import {loadLlamaModelInfo} from 'llama.rn';
import {runInAction} from 'mobx';
import * as RNFS from '@dr.pogodin/react-native-fs';

import {createModel} from '../../../jest/fixtures/models';
import {downloadManager} from '../../services/downloads';
import {Model, ModelOrigin, ModelType} from '../../utils/types';
import {modelStore} from '..';

jest.mock('../../services/deviceRules/rules', () => ({
  fetchRules: jest.fn().mockResolvedValue(null),
}));

const vision = (id: string, more: Partial<Model> = {}) =>
  createModel({
    id,
    filename: id.split('/').pop(),
    origin: ModelOrigin.HF,
    supportsMultimodal: true,
    ...more,
  }) as Model;

const projector = (id: string, more: Partial<Model> = {}) =>
  createModel({
    id,
    filename: id.split('/').pop(),
    origin: ModelOrigin.HF,
    modelType: ModelType.PROJECTION,
    ...more,
  }) as Model;

const setModels = (...models: Model[]) =>
  runInAction(() => {
    modelStore.models = models;
  });

const listedIds = () => modelStore.models.map(m => m.id);

describe('ModelStore catalog', () => {
  let isDownloading: jest.SpyInstance;

  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation();
    isDownloading = jest
      .spyOn(downloadManager, 'isDownloading')
      .mockReturnValue(false);
    runInAction(() => {
      modelStore.models = [];
      modelStore.context = undefined;
      modelStore.activeModelId = undefined;
      modelStore.activeProjectionModelId = undefined;
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    runInAction(() => {
      modelStore.context = undefined;
      modelStore.activeProjectionModelId = undefined;
    });
  });

  describe('removing an entry', () => {
    it('removes a model without a file', () => {
      const model = vision('a/r/m.gguf', {isDownloaded: false});
      setModels(model);

      expect(modelStore.removeModelFromList(model)).toBe(true);
      expect(listedIds()).toEqual([]);
    });

    it('keeps a downloaded model', () => {
      const model = vision('a/r/m.gguf', {isDownloaded: true});
      setModels(model);

      expect(modelStore.removeModelFromList(model)).toBe(false);
      expect(listedIds()).toEqual([model.id]);
    });

    it('keeps a model with the same id from another origin', () => {
      const model = vision('a/r/m.gguf', {isDownloaded: false});
      setModels(model);

      expect(
        modelStore.removeModelFromList({...model, origin: ModelOrigin.PRESET}),
      ).toBe(false);
      expect(listedIds()).toEqual([model.id]);
    });

    it('removes only a local model by its path', () => {
      const fullPath = '/files/m.gguf';
      setModels(
        vision('hub', {fullPath}),
        vision('local', {fullPath, origin: ModelOrigin.LOCAL}),
      );

      modelStore.removeModelByFullPath('/files/other.gguf');
      expect(listedIds()).toEqual(['hub', 'local']);

      modelStore.removeModelByFullPath(fullPath);
      expect(listedIds()).toEqual(['hub']);
    });
  });

  describe('the projectors of a vision model', () => {
    const own = projector('a/seer/mmproj-f16.gguf');
    const second = projector('a/seer/mmproj-q8.gguf');
    const similarRepo = projector('a/seer-large/mmproj-f16.gguf');

    const compatibleIds = (id: string) =>
      modelStore.getCompatibleProjectionModels(id).map(m => m.id);

    it('come from its own list when it has one', () => {
      setModels(
        vision('a/seer/m.gguf', {compatibleProjectionModels: [second.id]}),
        own,
        second,
      );

      expect(compatibleIds('a/seer/m.gguf')).toEqual([second.id]);
    });

    it('come from its repository when it has no list', () => {
      setModels(vision('a/seer/m.gguf'), own, second, similarRepo);

      expect(compatibleIds('a/seer/m.gguf')).toEqual([own.id, second.id]);
    });

    it('are none for a text model, an unknown model or an id without a repository', () => {
      setModels(
        vision('a/seer/text.gguf', {supportsMultimodal: false}),
        vision('plain'),
        own,
      );

      expect(compatibleIds('a/seer/text.gguf')).toEqual([]);
      expect(compatibleIds('unknown')).toEqual([]);
      expect(compatibleIds('plain')).toEqual([]);
    });

    it('change the default only of a vision model', () => {
      setModels(
        vision('a/seer/m.gguf'),
        vision('a/seer/text.gguf', {supportsMultimodal: false}),
        own,
      );

      modelStore.setDefaultProjectionModel('a/seer/m.gguf', own.id);
      modelStore.setDefaultProjectionModel('a/seer/text.gguf', own.id);

      expect(modelStore.getDefaultProjectionModel('a/seer/m.gguf')?.id).toBe(
        own.id,
      );
      expect(
        modelStore.getDefaultProjectionModel('a/seer/text.gguf'),
      ).toBeUndefined();
      expect(modelStore.models[1].defaultProjectionModel).toBeUndefined();
    });
  });

  describe('projector status', () => {
    const id = 'a/seer/mmproj.gguf';
    const model = vision('a/seer/m.gguf', {defaultProjectionModel: id});

    it.each([
      {state: 'not_needed', available: true, needs: false},
      {state: 'missing', available: false, needs: true},
      {state: 'missing', available: false, needs: true, entry: {}},
      {
        state: 'downloading',
        available: true,
        needs: true,
        entry: {},
        downloading: true,
      },
      {
        state: 'downloaded',
        available: true,
        needs: true,
        entry: {isDownloaded: true},
      },
    ])(
      'is $state (entry $entry, needed $needs)',
      ({state, available, needs, entry, downloading}) => {
        const subject = {...model, supportsMultimodal: needs};
        setModels(
          subject,
          ...(entry ? [projector(id, {isDownloaded: false, ...entry})] : []),
        );
        isDownloading.mockReturnValue(Boolean(downloading));

        const status = modelStore.getProjectionModelStatus(subject);

        expect(status.state).toBe(state);
        expect(status.projectionModel?.id).toBe(entry && id);
        expect(modelStore.hasRequiredProjectionModel(subject)).toBe(available);
      },
    );
  });

  describe('deleting a projector', () => {
    const id = 'a/seer/mmproj.gguf';

    it('refuses while a loaded model uses it', async () => {
      setModels(projector(id, {isDownloaded: true}));
      runInAction(() => {
        modelStore.context = {} as any;
        modelStore.activeProjectionModelId = id;
      });

      await expect(
        modelStore.deleteModel(modelStore.models[0]),
      ).rejects.toThrow('Projection model is currently active');
      expect(RNFS.unlink).not.toHaveBeenCalled();
    });

    it('allows it when the loaded model is gone but still noted as active', () => {
      setModels(projector(id, {isDownloaded: true}));
      runInAction(() => {
        modelStore.activeProjectionModelId = id;
      });

      expect(modelStore.canDeleteProjectionModel(id).canDelete).toBe(true);
    });

    it('refuses an id that is not a projector', () => {
      setModels(vision('a/seer/m.gguf'));

      expect(modelStore.canDeleteProjectionModel('a/seer/m.gguf')).toEqual({
        canDelete: false,
        reason: 'Model not found or not a projection model',
      });
    });
  });

  describe('a file whose header has no chat model metadata', () => {
    const readHeader = async (info: object) => {
      (loadLlamaModelInfo as jest.Mock).mockResolvedValueOnce(info);
      setModels(
        createModel({
          id: 'local',
          filename: 'vision.gguf',
          fullPath: '/files/vision.gguf',
          origin: ModelOrigin.LOCAL,
          modelType: undefined,
        }) as Model,
      );
      await modelStore.fetchAndPersistGGUFMetadata(modelStore.models[0]);
      return modelStore.models[0];
    };

    it('becomes a projector when the header says so', async () => {
      const model = await readHeader({'general.architecture': 'clip'});

      expect(model.ggufRole).toBe('projector');
      expect(model.modelType).toBe(ModelType.PROJECTION);
    });

    it('stays unclassified when the header says nothing', async () => {
      const model = await readHeader({'general.name': 'something'});

      expect(model.ggufRole).toBeUndefined();
      expect(model.modelType).toBeUndefined();
    });
  });
});
