import React from 'react';
import {runInAction} from 'mobx';
import * as memory from '../../../services/memory';
import NativeHardwareInfo from '../../../specs/NativeHardwareInfo';
import {RecommendedModelsCard} from '../../../components/RecommendedModelsCard/RecommendedModelsCard';
import {render, waitFor, fireEvent} from '../../../../jest/test-utils';
import {createModel} from '../../../../jest/fixtures/models';
import {modelStore} from '../../../store';
import {hfAsModel} from '../../../utils';
import {StartModel} from '../Models';
import {
  findRecommended,
  labelFor,
  recommendedModels,
  isUncensoredModel,
} from '../library';

const otherRepo = 'example/another-model';
const otherHash = '0'.repeat(64);

describe.each(recommendedModels)('QA-160 suggestion for $entry.tier', item => {
  const {entry, hfModel, modelFile} = item;
  const model = hfAsModel(hfModel, modelFile);
  const noHash = {...model, hfModelFile: undefined};
  const replacement = hfAsModel(hfModel, {
    ...modelFile,
    lfs: {size: entry.sizeBytes, pointerSize: 135, oid: otherHash},
  });
  it('keeps the chat category without treating an ID alone as a file match', () => {
    const legacy = createModel({
      id: entry.id,
      filename: 'local.gguf',
      name: 'Local',
      size: 0,
    });
    expect(isUncensoredModel(legacy)).toBe(true);
    expect(findRecommended(legacy)).toBeUndefined();
    expect(labelFor(legacy)).toBe('Local');
  });
  it.each([
    ['exact file', model],
    [
      'renamed copy',
      {...noHash, id: 'copy', filename: 'copy.gguf', hash: entry.sha256},
    ],
    ['matching details without a hash', noHash],
  ] as const)('recognizes the %s', (_, candidate) => {
    expect(findRecommended(candidate)).toBe(item);
  });
  it.each([
    ['different size', {...noHash, size: model.size + 1}],
    [
      'different repository',
      {...noHash, id: 'other', hfModel: {...hfModel, id: otherRepo}},
    ],
    ['different local hash', {...model, hash: otherHash}],
    ['different remote file', replacement],
  ] as const)('rejects a %s despite a matching name', (_, candidate) => {
    expect(findRecommended(candidate)).toBeUndefined();
    expect(labelFor(candidate)).toBe(candidate.name.replace(/\.gguf$/i, ''));
  });
});

describe('QA-160 two files of the same name', () => {
  const {hfModel, modelFile} = recommendedModels[0];
  const file = {
    ...modelFile,
    pinned: false,
    displayName: 'Other version',
    lfs: {size: modelFile.size ?? 0, pointerSize: 135, oid: otherHash},
  };
  const other = hfAsModel({...hfModel, id: otherRepo, siblings: [file]}, file);
  const pinned = hfAsModel(hfModel, modelFile);
  const options = {
    withSafeArea: true,
    withNavigation: true,
    withBottomSheetProvider: true,
  };
  const previous = {
    models: modelStore.models,
    lastUsedModelId: modelStore.lastUsedModelId,
    activeModelId: modelStore.activeModelId,
    engine: modelStore.engine,
  };
  beforeEach(() => {
    jest.clearAllMocks();
    (NativeHardwareInfo.getMemoryInfo as jest.Mock).mockResolvedValue({
      totalBytes: 11_650_000_000,
      availableBytes: 4.2e9,
      memAvailableBytes: 4.2e9,
      lowMemThresholdBytes: 256e6,
      lowMemory: false,
      processRssBytes: 100e6,
    });
    jest
      .spyOn(memory, 'readTotalMemory')
      .mockResolvedValue({state: 'read', bytes: 11_650_000_000});
    runInAction(() => {
      modelStore.models = [];
      modelStore.lastUsedModelId = undefined;
      modelStore.activeModelId = undefined;
      modelStore.engine = undefined;
    });
  });
  afterEach(() => {
    jest.restoreAllMocks();
    runInAction(() => {
      Object.assign(modelStore, previous);
    });
  });
  it.each([
    ['Other version', other, false],
    ['Downloading ' + recommendedModels[0].entry.displayName, pinned, true],
  ] as const)('labels the transfer as %s', async (label, model, suggested) => {
    jest.spyOn(modelStore, 'activeDownloads', 'get').mockReturnValue([
      {
        modelId: model.id,
        model,
        progress: 25,
        bytesDownloaded: model.size / 4,
        bytesTotal: model.size,
        speedLabel: '',
        etaLabel: '',
      },
    ]);
    const view = render(<StartModel />, options);
    expect(await view.findByText(label + ' · 25%')).toBeTruthy();
    expect(Boolean(view.queryByTestId('recommended-picker'))).toBe(suggested);
  });
  const renamed = {
    ...pinned,
    id: 'copy',
    filename: 'renamed.gguf',
    hash: recommendedModels[0].entry.sha256,
    isDownloaded: true,
  };
  it.each([
    ['another file', [{...other, isDownloaded: true}], 1],
    ['the suggested file', [{...pinned, isDownloaded: true}], 0],
    ['a renamed copy after an unfinished download', [pinned, renamed], 0],
  ] as const)(
    'checks download availability with %s on the phone',
    async (_, files, requests) => {
      runInAction(() => {
        modelStore.models = [...files];
      });
      const view = render(
        <RecommendedModelsCard deviceMemoryBytes={11_650_000_000} />,
        options,
      );
      const button = await view.findByTestId(
        'recommended-download-' + modelFile.rfilename,
      );
      fireEvent.press(button);
      expect(modelStore.downloadHFModel).toHaveBeenCalledTimes(requests);
    },
  );
  it.each([false, true])(
    'prefers the suggested file unless another one was used last (previous: %s)',
    async previousChoice => {
      runInAction(() => {
        modelStore.lastUsedModelId = previousChoice ? other.id : undefined;
        modelStore.models = [other, pinned].map(m => ({
          ...m,
          isDownloaded: true,
        }));
      });
      render(<StartModel />, options);
      await waitFor(() =>
        expect(modelStore.selectModel).toHaveBeenCalledTimes(1),
      );
      expect((modelStore.selectModel as jest.Mock).mock.calls[0][0].id).toBe(
        previousChoice ? other.id : pinned.id,
      );
    },
  );
});
