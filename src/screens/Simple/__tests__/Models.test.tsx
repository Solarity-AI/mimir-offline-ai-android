import React from 'react';
import {Alert, Platform} from 'react-native';
import {runInAction} from 'mobx';
import {act, fireEvent, render, waitFor} from '../../../../jest/test-utils';
import {createModel} from '../../../../jest/fixtures/models';
import {modelStore} from '../../../store';
import {ModelOrigin} from '../../../utils/types';
import {EXTENDED_UI} from '../../../config/features';
import * as memoryService from '../../../services/memory';
import {SimpleModels, StartModel} from '../Models';
import {SimpleSettings} from '../Settings';
import {defaultRecommended, recommendedModels} from '../library';

const options = {
  withSafeArea: true,
  withNavigation: true,
  withBottomSheetProvider: true,
};
const previousOS = Platform.OS;
const previousVersion = Platform.Version;

const [smallItem, mediumItem, largeItem] = recommendedModels;

const smallModel = createModel({
  id: smallItem.entry.id,
  name: smallItem.entry.displayName,
  isDownloaded: true,
  size: smallItem.entry.sizeBytes,
  filename: smallItem.modelFile.rfilename,
  origin: ModelOrigin.HF,
});

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(memoryService, 'readTotalMemory').mockResolvedValue({
    state: 'read',
    bytes: 11_650_000_000,
  });
  Object.defineProperty(Platform, 'OS', {value: 'android', configurable: true});
  Object.defineProperty(Platform, 'Version', {value: 37, configurable: true});
  runInAction(() => {
    modelStore.models = [];
    modelStore.libraryReady = true;
    modelStore.lastLoadCrash = false;
    modelStore.modelLoadError = null;
    modelStore.activeModelId = undefined;
    modelStore.modelFolder.busy = false;
    modelStore.modelFolder.progress = undefined;
  });
});
afterEach(() => {
  Object.defineProperty(Platform, 'OS', {
    value: previousOS,
    configurable: true,
  });
  Object.defineProperty(Platform, 'Version', {
    value: previousVersion,
    configurable: true,
  });
  jest.restoreAllMocks();
});

it('shows 3 uncensored defaults with Small preselected and opens Small on finish', async () => {
  expect(EXTENDED_UI).toBe(false);
  const view = render(<StartModel />, options);

  await waitFor(() =>
    expect(view.getByText(/1\.13 GB · Needs 3 GB RAM · Fits/)).toBeTruthy(),
  );
  expect(view.getByText('Small · LFM3 1.7B Uncensored')).toBeTruthy();
  expect(view.getByText('Medium · Qwen3.5 4B Uncensored')).toBeTruthy();
  expect(view.getByText('Large · Ornith 1.5 9B Uncensored')).toBeTruthy();
  expect(view.getByText(smallItem.entry.summary)).toBeTruthy();
  expect(view.getByText(mediumItem.entry.summary)).toBeTruthy();
  expect(view.getByText(largeItem.entry.summary)).toBeTruthy();
  expect(
    view.getByTestId('recommended-option-small').props.accessibilityState
      .selected,
  ).toBe(true);

  fireEvent.press(view.getByText('Download and start'));
  expect(modelStore.downloadHFModel).toHaveBeenCalledWith(
    expect.objectContaining({id: defaultRecommended.entry.hfRepo}),
    expect.objectContaining({
      rfilename: defaultRecommended.entry.hfFilename,
      size: defaultRecommended.entry.sizeBytes,
      lfs: expect.objectContaining({
        oid: defaultRecommended.entry.sha256,
      }),
    }),
    {enableVision: false},
  );
  act(() =>
    runInAction(() => {
      modelStore.models = [smallModel];
    }),
  );
  await waitFor(() => expect(modelStore.selectModel).toHaveBeenCalledTimes(1));
  expect(view.queryByText('Download and start')).toBeNull();
});

it('lets the user switch the selected default to Medium or Large before downloading', async () => {
  const view = render(<StartModel />, options);
  await waitFor(() =>
    expect(view.getByText(/7\.36 GB · Needs 12 GB RAM · Fits/)).toBeTruthy(),
  );

  fireEvent.press(view.getByTestId('recommended-option-large'));
  expect(
    view.getByTestId('recommended-option-large').props.accessibilityState
      .selected,
  ).toBe(true);
  fireEvent.press(view.getByTestId('download-and-start'));

  expect(modelStore.downloadHFModel).toHaveBeenCalledWith(
    expect.objectContaining({id: largeItem.entry.hfRepo}),
    expect.objectContaining({
      rfilename: largeItem.entry.hfFilename,
      size: largeItem.entry.sizeBytes,
      lfs: expect.objectContaining({oid: largeItem.entry.sha256}),
    }),
    {enableVision: false},
  );
});

it('waits for byte-verified migration before opening a previous download', async () => {
  runInAction(() => {
    modelStore.models = [smallModel];
    modelStore.modelFolder.busy = true;
    modelStore.modelFolder.progress = {
      phase: 'migrate',
      name: smallModel.filename,
      index: 0,
      total: 1,
      bytes: 300,
      totalBytes: 1000,
    };
  });
  const view = render(<StartModel />, options);
  expect(view.getByText('Moving model 1 of 1 · 30%')).toBeTruthy();
  expect(modelStore.selectModel).not.toHaveBeenCalled();
  act(() =>
    runInAction(() => {
      modelStore.modelFolder.busy = false;
      modelStore.modelFolder.progress = undefined;
    }),
  );
  await waitFor(() => expect(modelStore.selectModel).toHaveBeenCalledTimes(1));
});

it('does not retry a crashing model automatically', () => {
  runInAction(() => {
    modelStore.models = [smallModel];
    modelStore.lastLoadCrash = true;
  });
  const view = render(<StartModel />, options);
  expect(modelStore.selectModel).not.toHaveBeenCalled();
  fireEvent.press(view.getByText('Start chat'));
  expect(modelStore.selectModel).toHaveBeenCalledTimes(1);
});

it('shows local chat models, remaining recommended tiers, search and folder', async () => {
  const confirm = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  runInAction(() => {
    modelStore.models = [
      smallModel,
      createModel({
        id: 'cloud',
        name: 'Hidden server',
        isDownloaded: true,
        origin: ModelOrigin.REMOTE,
      }),
    ];
  });
  const view = render(<SimpleModels />, options);
  await waitFor(() =>
    expect(view.getByTestId('recommended-download-medium')).toBeTruthy(),
  );
  expect(view.queryByText('Hidden server')).toBeNull();
  expect(view.getAllByText(smallItem.entry.displayName)).toHaveLength(1);
  expect(view.queryByTestId('recommended-card-small')).toBeNull();
  expect(view.getByTestId('recommended-card-medium')).toBeTruthy();
  expect(view.getByTestId('recommended-card-large')).toBeTruthy();
  expect(view.getByLabelText('Search Hugging Face')).toBeTruthy();

  fireEvent.press(view.getByTestId('recommended-download-medium'));
  expect(modelStore.downloadHFModel).toHaveBeenCalledWith(
    expect.objectContaining({id: mediumItem.entry.hfRepo}),
    expect.objectContaining({
      rfilename: mediumItem.entry.hfFilename,
      lfs: expect.objectContaining({oid: mediumItem.entry.sha256}),
    }),
    {enableVision: false},
  );

  fireEvent.press(view.getByLabelText(`Delete ${smallItem.entry.displayName}`));
  expect(modelStore.deleteModel).not.toHaveBeenCalled();
  confirm.mock.calls[0][2]
    ?.find(item => item.style === 'destructive')
    ?.onPress?.();
  expect(modelStore.deleteModel).toHaveBeenCalledTimes(1);
  fireEvent.press(view.getByText('Open folder'));
  expect(modelStore.openModelFolder).toHaveBeenCalledTimes(1);
});

it('never offers models that cannot fit as defaults on a 6 GB phone', async () => {
  jest.spyOn(memoryService, 'readTotalMemory').mockResolvedValue({
    state: 'read',
    bytes: 6_000_000_000,
  });
  const start = render(<StartModel />, options);
  await waitFor(() =>
    expect(start.getByTestId('recommended-option-small')).toBeTruthy(),
  );
  await waitFor(() => {
    expect(start.queryByTestId('recommended-option-medium')).toBeNull();
    expect(start.queryByTestId('recommended-option-large')).toBeNull();
  });

  const modelsScreen = render(<SimpleModels />, options);
  await waitFor(() =>
    expect(modelsScreen.getByTestId('recommended-card-small')).toBeTruthy(),
  );
  await waitFor(() => {
    expect(modelsScreen.queryByTestId('recommended-card-medium')).toBeNull();
    expect(modelsScreen.queryByTestId('recommended-card-large')).toBeNull();
  });
});

it('shows only appearance, storage, version and problem report in settings', () => {
  const view = render(<SimpleSettings />, options);
  for (const label of [
    'Light',
    'Dark',
    'Download/Mimir/models',
    'Open folder',
    'Problem report',
  ]) {
    expect(view.getByText(label)).toBeTruthy();
  }
  expect(view.getByText(/^Mimir · /)).toBeTruthy();
  expect(
    view.queryByText(
      /Advanced|Pals|Benchmark|server|sign in|feedback|speech|generation|template/i,
    ),
  ).toBeNull();
});
