import React from 'react';
import {Alert, Platform} from 'react-native';
import {runInAction} from 'mobx';
import {act, fireEvent, render, waitFor} from '../../../../jest/test-utils';
import {createModel} from '../../../../jest/fixtures/models';
import {modelStore} from '../../../store';
import {ModelOrigin} from '../../../utils/types';
import {EXTENDED_UI} from '../../../config/features';
import {SimpleModels, StartModel} from '../Models';
import {SimpleSettings} from '../Settings';
import {gemma} from '../library';

const options = {
  withSafeArea: true,
  withNavigation: true,
  withBottomSheetProvider: true,
};
const previousOS = Platform.OS;
const previousVersion = Platform.Version;
const gemmaModel = createModel({
  id: gemma.hfModel.id + '/' + gemma.modelFile.rfilename,
  name: 'Gemma 3',
  isDownloaded: true,
  size: 806058240,
  filename: gemma.modelFile.rfilename,
  origin: ModelOrigin.HF,
});

beforeEach(() => {
  jest.clearAllMocks();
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

it('pins 1 verified Gemma and opens it when the transfer finishes', async () => {
  expect(EXTENDED_UI).toBe(false);
  const view = render(<StartModel />, options);
  expect(view.getByText('Gemma 3 1B')).toBeTruthy();
  fireEvent.press(view.getByText('Download and start'));
  expect(modelStore.downloadHFModel).toHaveBeenCalledWith(
    expect.objectContaining({id: 'lmstudio-community/gemma-3-1b-it-GGUF'}),
    expect.objectContaining({
      rfilename: 'gemma-3-1b-it-Q4_K_M.gguf',
      size: 806058240,
      lfs: expect.objectContaining({
        oid: '8d78d9d059a7605c401c105e169e0b08e9f0edc603ceb842f1c4bbb834296d17',
      }),
    }),
    {enableVision: false},
  );
  act(() =>
    runInAction(() => {
      modelStore.models = [gemmaModel];
    }),
  );
  await waitFor(() => expect(modelStore.selectModel).toHaveBeenCalledTimes(1));
  expect(view.queryByText('Download and start')).toBeNull();
});

it('waits for byte-verified migration before opening a previous download', async () => {
  runInAction(() => {
    modelStore.models = [gemmaModel];
    modelStore.modelFolder.busy = true;
    modelStore.modelFolder.progress = {
      phase: 'migrate',
      name: gemmaModel.filename,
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
    modelStore.models = [gemmaModel];
    modelStore.lastLoadCrash = true;
  });
  const view = render(<StartModel />, options);
  expect(modelStore.selectModel).not.toHaveBeenCalled();
  fireEvent.press(view.getByText('Start chat'));
  expect(modelStore.selectModel).toHaveBeenCalledTimes(1);
});

it('shows local chat models only, confirms deletion and opens the folder', () => {
  const confirm = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  runInAction(() => {
    modelStore.models = [
      gemmaModel,
      createModel({
        id: 'cloud',
        name: 'Hidden server',
        isDownloaded: true,
        origin: ModelOrigin.REMOTE,
      }),
    ];
  });
  const view = render(<SimpleModels />, options);
  expect(view.queryByText('Hidden server')).toBeNull();
  expect(view.getAllByText('Gemma 3 1B')).toHaveLength(1);
  expect(view.getByLabelText('Search Hugging Face')).toBeTruthy();
  fireEvent.press(view.getByLabelText('Delete Gemma 3 1B'));
  expect(modelStore.deleteModel).not.toHaveBeenCalled();
  confirm.mock.calls[0][2]
    ?.find(item => item.style === 'destructive')
    ?.onPress?.();
  expect(modelStore.deleteModel).toHaveBeenCalledTimes(1);
  fireEvent.press(view.getByText('Open folder'));
  expect(modelStore.openModelFolder).toHaveBeenCalledTimes(1);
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
