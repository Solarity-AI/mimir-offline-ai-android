import React from 'react';
import {Alert, Platform} from 'react-native';
import DeviceInfo from 'react-native-device-info';
import {runInAction} from 'mobx';
import {act, fireEvent, render, waitFor} from '../../../../jest/test-utils';
import {createModel} from '../../../../jest/fixtures/models';
import {modelStore} from '../../../store';
import NativeHardwareInfo from '../../../specs/NativeHardwareInfo';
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
  (NativeHardwareInfo.getMemoryInfo as jest.Mock).mockResolvedValue({
    totalBytes: 11_650_000_000,
    availableBytes: 4.2e9,
    memAvailableBytes: 4.2e9,
    lowMemThresholdBytes: 256e6,
    lowMemory: false,
    processRssBytes: 100e6,
  });
  jest.spyOn(memoryService, 'readTotalMemory').mockResolvedValue({
    state: 'read',
    bytes: 11_650_000_000,
  });
  Object.defineProperty(Platform, 'OS', {value: 'android', configurable: true});
  Object.defineProperty(Platform, 'Version', {value: 37, configurable: true});
  runInAction(() => {
    modelStore.models = [];
    modelStore.lastUsedModelId = undefined;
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

it('blocks the default download when its storage reserve will not fit', async () => {
  jest
    .spyOn(DeviceInfo, 'getFreeDiskStorage')
    .mockResolvedValueOnce(1_200_000_000);
  const view = render(<StartModel />, options);
  const action = await view.findByTestId('download-and-start');
  await waitFor(() =>
    expect(action.props.accessibilityState.disabled).toBe(true),
  );
  expect(view.getByText(/Not enough storage.*1.20 GB free/)).toBeTruthy();
  fireEvent.press(action);
  expect(modelStore.downloadHFModel).not.toHaveBeenCalled();
});

it('shows 3 uncensored defaults with Small preselected and opens Small on finish', async () => {
  expect(EXTENDED_UI).toBe(false);
  const view = render(<StartModel />, options);

  await waitFor(() =>
    expect(view.getByText(/1\.13 GB · Needs 3 GB RAM · Fits/)).toBeTruthy(),
  );
  expect(view.getByText('Small · LFM3 1.7B Uncensored')).toBeTruthy();
  expect(view.getByText('Medium · Qwen3.5 4B Uncensored')).toBeTruthy();
  expect(view.getByText('Large · Huihui 9B Uncensored')).toBeTruthy();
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
    expect(view.getByText(/4\.62 GB · Needs 12 GB RAM · Fits/)).toBeTruthy(),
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

it('does not retry a crashing model automatically', async () => {
  runInAction(() => {
    modelStore.models = [smallModel];
    modelStore.lastLoadCrash = true;
  });
  const view = render(<StartModel />, options);
  const startChat = await view.findByText('Start chat');
  expect(modelStore.selectModel).not.toHaveBeenCalled();
  fireEvent.press(startChat);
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

it('uses the lower live memory reading for both sets of recommendations', async () => {
  jest.spyOn(NativeHardwareInfo, 'getMemoryInfo').mockResolvedValue({
    totalBytes: 11_650_000_000,
    availableBytes: 6e9,
    memAvailableBytes: 2e9,
    lowMemThresholdBytes: 256e6,
    lowMemory: false,
    processRssBytes: 100e6,
  });
  const start = render(<StartModel />, options);
  await waitFor(() =>
    expect(start.getByText(/1\.13 GB · Needs 3 GB RAM · Fits/)).toBeTruthy(),
  );
  expect(start.queryByTestId('recommended-option-large')).toBeNull();
  expect(start.queryByTestId('recommended-option-medium')).toBeNull();
  const list = render(<SimpleModels />, options);
  await waitFor(() =>
    expect(list.getByTestId('recommended-card-small')).toBeTruthy(),
  );
  expect(list.queryByTestId('recommended-card-large')).toBeNull();
  expect(list.queryByTestId('recommended-card-medium')).toBeNull();
});

it('offers no default during critical pressure even if the phone has 12 GB', async () => {
  jest.spyOn(NativeHardwareInfo, 'getMemoryInfo').mockResolvedValue({
    totalBytes: 11_650_000_000,
    availableBytes: 500e6,
    memAvailableBytes: 500e6,
    lowMemThresholdBytes: 600e6,
    lowMemory: true,
    processRssBytes: 100e6,
  });
  const start = render(<StartModel />, options);
  await waitFor(() =>
    expect(start.getByText(/close other apps/i)).toBeTruthy(),
  );
  expect(start.queryByTestId('recommended-option-small')).toBeNull();
  expect(start.queryByTestId('download-and-start')).toBeNull();
});

it('keeps a downloaded Q6 optional and starts an eligible model instead', async () => {
  const old = createModel({
    id: 'old-large',
    name: 'Ornith Q6',
    isDownloaded: true,
    origin: ModelOrigin.HF,
    filename: 'Ornith-1.5-9B-uncensored.Q6_K.gguf',
    size: 7_359_259_808,
  });
  runInAction(() => {
    modelStore.models = [old, smallModel];
    modelStore.lastUsedModelId = old.id;
  });
  const view = render(<StartModel />, options);
  await waitFor(() =>
    expect(modelStore.selectModel).toHaveBeenCalledWith(
      expect.objectContaining({id: smallModel.id}),
    ),
  );
  view.unmount();
  const list = render(<SimpleModels />, options);
  await waitFor(() =>
    expect(list.getByText(/Optional · Needs about .* GB/)).toBeTruthy(),
  );
  expect(modelStore.deleteModel).not.toHaveBeenCalled();
});

it('does not present the old Q6 as the start model when it is the only download', async () => {
  const old = createModel({
    id: 'only-q6',
    name: 'Ornith Q6',
    isDownloaded: true,
    origin: ModelOrigin.HF,
    filename: 'Ornith-1.5-9B-uncensored.Q6_K.gguf',
    size: 7_359_259_808,
  });
  runInAction(() => {
    modelStore.models = [old];
    modelStore.lastUsedModelId = old.id;
  });
  const start = render(<StartModel />, options);
  await start.findByTestId('recommended-option-small');
  expect(start.queryByText('Start chat')).toBeNull();
  expect(modelStore.selectModel).not.toHaveBeenCalled();
});
