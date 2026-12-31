import React from 'react';
import {Alert} from 'react-native';
import DeviceInfo from 'react-native-device-info';
import {runInAction} from 'mobx';
import {createDrawerNavigator} from '@react-navigation/drawer';

import {act, fireEvent, render, within} from '../../../../jest/test-utils';
import {createModel} from '../../../../jest/fixtures/models';
import {modelStore} from '../../../store';
import {l10n} from '../../../locales';
import {ModelOrigin} from '../../../utils/types';
import {LIBRARY_CATALOG} from '../../../utils/libraryCatalog';
import {canFitInStorage, MAX_FILE_BYTES} from '../../../utils/modelStorage';
import type {DownloadMemory} from '../../../hooks/useDownloadMemory';
import * as storage from '../../../components/RecommendedModelsCard/downloadSpace';
import {ModelLibrary, resetOpenCategories} from '../ModelLibrary';

const Drawer = createDrawerNavigator();
const title = l10n.en.models.verified.bestForPhone;
const row = /^(local|recommended|search)-card-/;
const roomy = {deviceMemoryBytes: 12e9, availableBytes: 10e9, lowMemory: false};
const tiny = createModel({
  id: 'Tiny',
  name: 'Tiny',
  filename: 'Tiny.gguf',
  origin: ModelOrigin.HF,
  isDownloaded: true,
  size: 500e6,
});
let free: number | null | undefined;
let params: unknown;

beforeEach(() => {
  jest.clearAllMocks();
  resetOpenCategories();
  free = 30e9;
  jest.spyOn(storage, 'useFreeStorage').mockImplementation(() => free);
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  runInAction(() => {
    modelStore.models = [];
    modelStore.engine = undefined;
    modelStore.activeModelId = undefined;
    modelStore.libraryReady = true;
    modelStore.isContextLoading = false;
    modelStore.modelFolder.busy = false;
  });
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

function open(memory: DownloadMemory = roomy, initialParams?: object) {
  const Models = ({route}: {route: {params?: object}}) => {
    params = route.params;
    return <ModelLibrary memory={memory} />;
  };
  const screen = (
    <Drawer.Navigator screenOptions={{headerShown: false}}>
      <Drawer.Screen
        name="Models"
        component={Models}
        initialParams={initialParams}
      />
    </Drawer.Navigator>
  );
  const view = render(screen, {
    withSafeArea: true,
    withNavigation: true,
    withBottomSheetProvider: true,
  });
  return {
    ...view,
    pick: () => fireEvent.press(view.getByLabelText(title)),
  };
}

it.each([
  [4e9, 'small-light'],
  [6e9, 'small'],
  [8e9, 'medium'],
  [12e9, 'large'],
] as const)(
  'offers one model inside its size card with %i bytes of RAM',
  (ram, band) => {
    const view = open({deviceMemoryBytes: ram, availableBytes: ram * 0.85});
    expect(view.queryAllByTestId(row)).toHaveLength(0);
    view.pick();
    expect(params).toMatchObject({bestFit: '1'});
    expect(view.getByLabelText(title)).toBeChecked();
    const cards = view.getAllByTestId(row);
    expect(cards).toHaveLength(1);
    const item = LIBRARY_CATALOG.find(
      entry => cards[0].props.testID === 'recommended-card-' + entry.id,
    )!;
    expect(item.tier).toBe(band === 'small-light' ? 'small' : band);
    expect(item.sizeBytes).toBeLessThanOrEqual(MAX_FILE_BYTES[band]);
    const group = view.getByTestId(item.category + '-' + item.tier);
    expect(
      within(group).getByTestId('recommended-download-' + item.id),
    ).toBeEnabled();
    expect(view.getByTestId('library-count')).toHaveTextContent(
      '1 of ' + LIBRARY_CATALOG.length,
    );
    expect(modelStore.downloadHFModel).not.toHaveBeenCalled();
    expect(modelStore.selectModel).not.toHaveBeenCalled();
    expect(Alert.alert).not.toHaveBeenCalled();
    fireEvent.press(view.getByTestId('recommended-download-' + item.id));
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    expect(modelStore.downloadHFModel).not.toHaveBeenCalled();
    view.pick();
    expect(view.queryAllByTestId(row)).toHaveLength(0);
    expect(view.getByLabelText(title)).not.toBeChecked();
  },
);

it('prefers a ready model on the phone even without a storage reading', () => {
  free = undefined;
  runInAction(() => {
    modelStore.models = [tiny];
  });
  const view = open();
  view.pick();
  expect(view.getAllByTestId(row)).toHaveLength(1);
  expect(view.getByLabelText('Load Tiny')).toBeEnabled();
  expect(modelStore.selectModel).not.toHaveBeenCalled();
});

it.each([undefined, null, 0, 1e8])(
  'offers no download when free space is %s',
  space => {
    free = space;
    expect(open().queryByLabelText(title)).toBeNull();
  },
);

it.each([
  {},
  {deviceMemoryBytes: 12e9},
  {...roomy, lowMemory: true},
  {...roomy, availableBytes: 0},
  {...roomy, deviceMemoryBytes: 2e9},
])('requires usable memory readings (%j)', memory => {
  expect(open(memory).queryByLabelText(title)).toBeNull();
});

it('updates the suggestion when disk space falls and keeps a way back', async () => {
  jest.mocked(storage.useFreeStorage).mockRestore();
  jest.useFakeTimers();
  const read = jest
    .spyOn(DeviceInfo, 'getFreeDiskStorage')
    .mockResolvedValue(30e9);
  const view = open(roomy, {bestFit: '1'});
  await act(async () => {});
  expect(view.getByLabelText(title)).toBeChecked();
  read.mockResolvedValue(1.5e9);
  await act(async () => {
    jest.advanceTimersByTime(10000);
  });
  const result = view.getByTestId(/^recommended-card-/);
  const item = LIBRARY_CATALOG.find(
    m => 'recommended-card-' + m.id === result.props.testID,
  )!;
  expect(canFitInStorage(item.sizeBytes, 1.5e9)).toBe(true);
  expect(item.tier).toBe('small');
  read.mockResolvedValue(0);
  await act(async () => {
    jest.advanceTimersByTime(10000);
  });
  expect(view.queryByLabelText(title)).toBeNull();
  expect(view.getByTestId('library-count')).toHaveTextContent(
    LIBRARY_CATALOG.length + ' of ' + LIBRARY_CATALOG.length,
  );
});

it('temporarily returns to regular results while searching and restores manual cards', () => {
  const view = open();
  fireEvent.press(view.getByTestId('category-card-censored'));
  fireEvent.press(view.getByTestId('size-card-censored-small'));
  const prior = view.getAllByTestId(row).map(x => x.props.testID);
  view.pick();
  const search = view.getByLabelText('Search Hugging Face');
  fireEvent.changeText(search, 'no such model here');
  expect(view.queryByLabelText(title)).toBeNull();
  expect(view.queryAllByTestId(row)).toHaveLength(0);
  fireEvent.changeText(search, '');
  expect(view.getAllByTestId(row)).toHaveLength(1);
  view.pick();
  expect(view.getAllByTestId(row).map(x => x.props.testID)).toEqual(prior);
});

it('does not recommend a downloaded file beyond the phone size limit', () => {
  runInAction(() => {
    modelStore.models = [
      createModel({
        id: 'Huge',
        filename: 'Huge.gguf',
        size: 8e9,
        isDownloaded: true,
        origin: ModelOrigin.HF,
      }),
    ];
  });
  const view = open({deviceMemoryBytes: 4e9, availableBytes: 3e9});
  view.pick();
  expect(view.getByTestId(/^recommended-card-/)).toBeTruthy();
  expect(view.queryByTestId('local-card-Huge')).toBeNull();
});

it('honors a chosen model kind and leaves it selected on return', () => {
  const original = modelStore.getProjectionModelStatus;
  modelStore.getProjectionModelStatus = jest.fn(() => ({
    isAvailable: true,
    state: 'downloaded' as const,
  }));
  try {
    runInAction(() => {
      modelStore.models = [tiny];
    });
    const view = open(roomy, {kinds: 'image'});
    view.pick();
    expect(view.getByTestId('local-card-Tiny')).toBeTruthy();
    expect(view.getAllByTestId(row)).toHaveLength(1);
    view.pick();
    expect(params).toMatchObject({kinds: 'image'});
    expect(view.getByTestId('kind-chip-image')).toBeChecked();
  } finally {
    modelStore.getProjectionModelStatus = original;
  }
});

it('keeps progress on a pick that is already downloading without a second start', () => {
  const first = open();
  first.pick();
  const id = first
    .getByTestId(/^recommended-card-/)
    .props.testID.slice('recommended-card-'.length);
  first.unmount();
  jest.spyOn(modelStore, 'activeDownloads', 'get').mockReturnValue([
    {
      modelId: id,
      model: createModel({id}),
      progress: 30,
      bytesDownloaded: 30,
      bytesTotal: 100,
      speedLabel: '',
      etaLabel: '',
    },
  ]);
  const view = open();
  view.pick();
  const action = view.getByTestId('recommended-download-' + id);
  expect(action).toBeDisabled();
  expect(view.getByText(/ · 30%$/)).toBeTruthy();
  fireEvent.press(action);
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(modelStore.downloadHFModel).not.toHaveBeenCalled();
});
