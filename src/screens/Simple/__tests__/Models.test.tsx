import React from 'react';
import {Alert, Platform, ScrollView, StyleSheet} from 'react-native';
import DeviceInfo from 'react-native-device-info';
import {runInAction} from 'mobx';
import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
} from '../../../../jest/test-utils';
import {createModel} from '../../../../jest/fixtures/models';
import {hfStore, modelStore} from '../../../store';
import {models as files} from '../../../../e2e/fixtures/verified-candidates.json';
import en from '../../../locales/en.json';
import NativeHardwareInfo from '../../../specs/NativeHardwareInfo';
import {ModelOrigin} from '../../../utils/types';
import {LIBRARY_CATALOG} from '../../../utils/libraryCatalog';
import {EXTENDED_UI} from '../../../config/features';
import * as memoryService from '../../../services/memory';
import {SimpleModels, StartModel} from '../Models';
import {resetOpenCategories} from '../ModelLibrary';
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

const catalogSmall = LIBRARY_CATALOG.find(
  m => m.sha256 === smallItem.entry.sha256,
)!;
const catalogMedium = LIBRARY_CATALOG.find(
  m => m.category === 'uncensored' && m.tier === 'medium',
)!;
const catalogLarge = LIBRARY_CATALOG.find(
  m => m.category === 'uncensored' && m.tier === 'large',
)!;

const smallModel = createModel({
  id: smallItem.entry.id,
  name: smallItem.entry.displayName,
  isDownloaded: true,
  size: smallItem.entry.sizeBytes,
  filename: smallItem.modelFile.rfilename,
  origin: ModelOrigin.HF,
});

function openModelCategories(view: ReturnType<typeof render>) {
  for (const id of ['category-card-uncensored', 'category-card-censored']) {
    const card = view.getByTestId(id);
    if (!card.props.accessibilityState?.expanded) fireEvent.press(card);
  }
}

beforeEach(() => {
  resetOpenCategories();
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
    modelStore.engine = undefined;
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
  openModelCategories(view);
  await waitFor(() =>
    expect(
      view.getByTestId('recommended-download-' + catalogMedium.id),
    ).toBeTruthy(),
  );
  expect(view.queryByText('Hidden server')).toBeNull();
  expect(view.getAllByText(smallItem.entry.displayName)).toHaveLength(1);
  expect(view.queryByTestId('recommended-card-' + catalogSmall.id)).toBeNull();
  expect(view.getByTestId('recommended-card-' + catalogMedium.id)).toBeTruthy();
  expect(view.getByTestId('recommended-card-' + catalogLarge.id)).toBeTruthy();
  expect(view.getByLabelText('Search Hugging Face')).toBeTruthy();

  fireEvent.press(view.getByTestId('recommended-download-' + catalogMedium.id));
  expect(modelStore.downloadHFModel).not.toHaveBeenCalled();
  expect(confirm.mock.calls[0][1]).toMatch(/Not verified with Mimir/);
  expect(confirm.mock.calls[0][1]).toMatch(/free/);
  await act(async () => {
    await confirm.mock.calls[0][2]
      ?.find(a => a.text === 'Download')
      ?.onPress?.();
  });
  expect(modelStore.downloadHFModel).toHaveBeenCalledWith(
    expect.objectContaining({id: catalogMedium.hfRepo}),
    expect.objectContaining({
      rfilename: catalogMedium.hfFilename,
      lfs: expect.objectContaining({oid: catalogMedium.sha256}),
    }),
    {enableVision: false},
  );

  fireEvent.press(view.getByText(smallItem.entry.displayName));
  fireEvent.press(view.getByLabelText(`Delete ${smallItem.entry.displayName}`));
  expect(modelStore.deleteModel).not.toHaveBeenCalled();
  confirm.mock.calls[1][2]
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
  openModelCategories(modelsScreen);
  const large = await modelsScreen.findByTestId(
    'recommended-card-' + catalogLarge.id,
  );
  await waitFor(() => {
    expect(StyleSheet.flatten(large.props.style).opacity).toBeLessThan(1);
    expect(
      modelsScreen.getByTestId('recommended-download-' + catalogLarge.id),
    ).toBeDisabled();
    expect(within(large).getByText(/too large for this phone/i)).toBeTruthy();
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
  openModelCategories(list);
  await waitFor(() => {
    const large = list.getByTestId('recommended-card-' + catalogLarge.id);
    expect(within(large).getByText(/too large for this phone/i)).toBeTruthy();
    expect(
      list.getByTestId('recommended-download-' + catalogLarge.id),
    ).toBeDisabled();
  });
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
  openModelCategories(list);
  fireEvent.press(list.getByText('Ornith Q6'));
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

it('shows 33 models once in 2 categories with accurate counts and search results', async () => {
  const view = render(<SimpleModels />, options);
  await view.findByText('33 of 33');
  expect(view.queryAllByTestId(/^recommended-card-/)).toHaveLength(0);
  openModelCategories(view);
  expect(modelStore.rescanModelFolder).toHaveBeenCalledWith({
    importForeign: 'models',
  });
  const sizes = ['Small', 'Medium', 'Large'];
  const headers = (count: number) =>
    sizes.map(
      (tier, i) =>
        tier +
        ' · ' +
        count +
        (count === 1 ? ' model' : ' models') +
        ' · for phones with ' +
        [6, 8, 12][i] +
        ' GB memory',
    );
  expect(view.getAllByRole('header').map(h => h.props.children)).toEqual([
    'Models',
    'Uncensored',
    ...headers(10),
    'Censored',
    ...headers(1),
  ]);
  const search = view.getByLabelText('Search Hugging Face');
  fireEvent.changeText(search, '  LuCioLe  ');
  expect(view.getByText('1 of 33')).toBeTruthy();
  expect(view.getByText('Luciole 1B')).toBeTruthy();
  fireEvent.changeText(search, 'no such download');
  expect(view.getByText('0 of 33')).toBeTruthy();
  fireEvent.changeText(search, '');
  expect(view.getAllByTestId(/^recommended-card-/)).toHaveLength(33);
});

it('uses 1 scroll surface with focus scrolling disabled across the entire Models page', () => {
  const view = render(<SimpleModels />, options);
  const lists = view.UNSAFE_getAllByType(ScrollView);
  expect(lists).toHaveLength(1);
  expect(lists[0].props.scrollsChildToFocus).toBe(false);
  expect(within(lists[0]).getByLabelText('Search Hugging Face')).toBeTruthy();
  expect(within(lists[0]).getByTestId('open-folder')).toBeTruthy();
});

it('keeps details closed until opened independently and shows 1 decimal GB', async () => {
  const view = render(<SimpleModels />, options);
  openModelCategories(view);
  const small = within(view.getByTestId('recommended-card-' + catalogSmall.id));
  await waitFor(() => expect(small.getByText(/1\.1 GB · fits/i)).toBeTruthy());
  expect(view.queryByText(/Not verified with Mimir/)).toBeNull();
  expect(view.queryByText(/Quantization/)).toBeNull();
  for (const entry of [catalogSmall, catalogMedium]) {
    expect(view.queryByText(entry.description)).toBeNull();
    fireEvent.press(view.getByText(entry.displayName));
  }
  expect(view.getByText(catalogSmall.description)).toBeTruthy();
  expect(view.getByText(catalogMedium.description)).toBeTruthy();
  expect(small.getByText('Quantization · ' + catalogSmall.quant)).toBeTruthy();
  expect(view.getAllByText(/Context · .* tokens/)).toHaveLength(2);
  expect(view.getAllByText(/Not verified with Mimir/)).toHaveLength(2);
  expect(view.getByText('Source · ' + catalogSmall.hfRepo)).toBeTruthy();
  fireEvent.press(view.getByText(catalogSmall.displayName));
  expect(view.queryByText(catalogSmall.description)).toBeNull();
  expect(view.getByText(catalogMedium.description)).toBeTruthy();
});

it('orders downloaded files by loaded state, fit, bytes, then name and dims oversized rows', async () => {
  const local = (name: string, size: number) =>
    createModel({
      id: name,
      name,
      filename: name + '.gguf',
      size,
      isDownloaded: true,
      origin: ModelOrigin.HF,
    });
  runInAction(() => {
    modelStore.models = [
      local('Zulu', 900e6),
      local('Oversized', 14e9),
      local('Active', 2e9),
      local('Alpha', 900e6),
      local('Tiny', 800e6),
    ];
    modelStore.activeModelId = 'Active';
    modelStore.engine = {} as NonNullable<typeof modelStore.engine>;
  });
  const view = render(<SimpleModels />, options);
  openModelCategories(view);
  await view.findByText(/14\.0 GB · too large for this phone/i);
  expect(view.getByText('38 of 38')).toBeTruthy();
  expect(view.queryByText(/On this phone/)).toBeNull();
  expect(
    within(view.getByTestId('censored-small')).getAllByTestId(/^local-card-/),
  ).toHaveLength(3);
  expect(
    view.getAllByTestId(/^local-card-/).map(row => row.props.testID),
  ).toEqual(
    ['Tiny', 'Alpha', 'Zulu', 'Active', 'Oversized'].map(
      name => 'local-card-' + name,
    ),
  );
  expect(
    StyleSheet.flatten(view.getByTestId('local-card-Oversized').props.style)
      .opacity,
  ).toBeLessThan(1);
  expect(view.getByLabelText('Delete Active')).toBeTruthy();
  fireEvent.press(view.getByLabelText('Load Tiny'));
  expect(modelStore.selectModel).toHaveBeenCalledWith(
    expect.objectContaining({id: 'Tiny'}),
  );
});

it('reveals a matching pinned description without approving the downloaded candidate', async () => {
  const file = files.find(f => f.id === 'small-09')!;
  runInAction(() => {
    modelStore.models = [
      createModel({
        id: file.hfModelId + '/' + file.filename,
        filename: file.filename,
        size: file.size,
        hash: file.sha256,
        name: 'Luciole',
        isDownloaded: true,
        origin: ModelOrigin.HF,
      }),
    ];
  });
  const view = render(<SimpleModels />, options);
  openModelCategories(view);
  fireEvent.press(await view.findByText('Luciole 1B'));
  expect(view.getByText(en.models.descriptions['small-09'])).toBeTruthy();
  expect(view.getByText(/Not verified with Mimir/)).toBeTruthy();
});

it('uses the same closed size order and exact description after a submitted search', async () => {
  const file = files.find(f => f.id === 'small-02')!;
  const mock = {
    ...smallItem.hfModel,
    id: 'models/generic-card',
    tags: [],
    siblings: [
      {
        ...smallItem.modelFile,
        rfilename: 'Larger.gguf',
        size: 2e9,
        lfs: undefined,
      },
      {
        ...smallItem.modelFile,
        rfilename: file.filename,
        size: file.size,
        lfs: {oid: file.sha256, size: file.size, pointerSize: 135},
      },
    ],
  };
  const initial = hfStore.models;
  const clear = hfStore.clearError;
  try {
    hfStore.models = [mock];
    hfStore.clearError = jest.fn();
    const view = render(<SimpleModels />, options);
    const field = view.getByLabelText('Search Hugging Face');
    fireEvent.changeText(field, 'Aggressive');
    expect(hfStore.fetchModels).not.toHaveBeenCalled();
    fireEvent(field, 'submitEditing');
    expect(hfStore.fetchModels).toHaveBeenCalledTimes(1);
    const readme = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 206,
      headers: {get: () => null},
      text: async () => 'An abliterated model.',
    } as unknown as Response);
    fireEvent.press(await view.findByText(mock.id));
    await view.findByText('Qwen3.5 2B Aggressive');
    expect(readme).toHaveBeenCalledWith(
      expect.stringContaining('/README.md'),
      expect.anything(),
    );
    const rows = view.getAllByTestId(/^search-card-/);
    expect(
      within(view.getByTestId('uncensored-medium')).getByTestId(
        'search-card-' + mock.id + '/Larger.gguf',
      ),
    ).toBeTruthy();
    expect(rows[0].props.testID).toContain(file.filename);
    expect(rows[1].props.testID).toContain('Larger.gguf');
    expect(view.queryByText(en.models.descriptions['small-02'])).toBeNull();
    fireEvent.press(view.getByText('Qwen3.5 2B Aggressive'));
    expect(view.getByText(en.models.descriptions['small-02'])).toBeTruthy();
    expect(view.getByText(/Not verified with Mimir/)).toBeTruthy();
  } finally {
    hfStore.models = initial;
    hfStore.clearError = clear;
  }
});

it('blocks catalog downloads without storage and shows the shortfall in details', async () => {
  jest.spyOn(DeviceInfo, 'getFreeDiskStorage').mockResolvedValue(1e9);
  const view = render(<SimpleModels />, options);
  openModelCategories(view);
  const action = await view.findByTestId(
    'recommended-download-' + catalogMedium.id,
  );
  expect(action).toBeDisabled();
  fireEvent.press(action);
  expect(modelStore.downloadHFModel).not.toHaveBeenCalled();
  fireEvent.press(view.getByText(catalogMedium.displayName));
  expect(view.getByText(/Not enough storage/)).toBeTruthy();
});

it('classifies copied files by marker or model card, while catalog identity takes priority', async () => {
  const censored = LIBRARY_CATALOG.find(
    m => m.category === 'censored' && m.tier === 'small',
  )!;
  const local = (id: string, size: number, extra = {}) =>
    createModel({
      id,
      name: id,
      filename: id + '.gguf',
      size,
      origin: ModelOrigin.LOCAL,
      isDownloaded: true,
      ...extra,
    });
  runInAction(() => {
    modelStore.models = [
      local('copied-heretic', 2e9),
      local('generic', 750e6, {
        hfModel: {
          ...smallItem.hfModel,
          id: 'repo/generic',
          tags: [],
          cardData: {description: 'An abliterated variant.'},
        },
      }),
      local('renamed-uncensored', censored.sizeBytes, {hash: censored.sha256}),
      local('huge', 16e9),
    ];
  });
  const view = render(<SimpleModels />, options);
  openModelCategories(view);
  await view.findByText('36 of 36');
  for (const [group, id] of [
    ['uncensored-medium', 'copied-heretic'],
    ['uncensored-small', 'generic'],
    ['censored-small', 'renamed-uncensored'],
    ['censored-large', 'huge'],
  ]) {
    expect(
      within(view.getByTestId(group)).getByTestId('local-card-' + id),
    ).toBeTruthy();
  }
  expect(view.queryByTestId('recommended-card-' + censored.id)).toBeNull();
});

it('uses the Android folder grant for copied files only on request', async () => {
  const view = render(<SimpleModels />, options);
  expect(modelStore.grantModelFolder).not.toHaveBeenCalled();
  await act(async () =>
    fireEvent.press(view.getByTestId('allow-copied-models')),
  );
  expect(modelStore.grantModelFolder).toHaveBeenCalledTimes(1);
  expect(modelStore.rescanModelFolder).toHaveBeenLastCalledWith({
    importForeign: 'models',
  });
});
