import React from 'react';
import {Alert, Platform} from 'react-native';
import DeviceInfo from 'react-native-device-info';
import {runInAction} from 'mobx';
import {fireEvent, render, waitFor, within} from '../../../../jest/test-utils';
import {createModel} from '../../../../jest/fixtures/models';
import {models as files} from '../../../../e2e/fixtures/verified-candidates.json';
import {hfStore, modelStore} from '../../../store';
import NativeHardwareInfo from '../../../specs/NativeHardwareInfo';
import * as memoryService from '../../../services/memory';
import {
  ModelOrigin,
  type HuggingFaceModel,
  type Model,
} from '../../../utils/types';
import {LIBRARY_CATALOG} from '../../../utils/libraryCatalog';
import {SimpleModels} from '../Models';
import {recommendedModels} from '../library';
import {resetOpenCategories} from '../ModelLibrary';

const options = {
  withSafeArea: true,
  withNavigation: true,
  withBottomSheetProvider: true,
};
const previousOS = Platform.OS;
const previousModels = hfStore.models;
const previousClear = hfStore.clearError;
const OTHER = "License · the maker's own terms, see the model page";
const MISSING = 'License · not stated, see the model page';

const entry = LIBRARY_CATALOG.find(m => m.tier === 'small')!;
const catalogLicense = files.find(m => m.sha256 === entry.sha256)!.license;

const repoWith = (tags: string[]): HuggingFaceModel => ({
  ...recommendedModels[0].hfModel,
  id: 'maker/unknown-model',
  tags,
  siblings: [
    {
      ...recommendedModels[0].modelFile,
      rfilename: 'unknown-Q4_K_M.gguf',
      size: 7e8,
      lfs: undefined,
    },
  ],
});

function openCards(view: ReturnType<typeof render>) {
  for (const cards of [/^category-card-/, /^size-card-/]) {
    for (const card of view.getAllByTestId(cards)) {
      if (!card.props.accessibilityState?.expanded) fireEvent.press(card);
    }
  }
}

const licencesIn = (card: ReturnType<typeof within>) =>
  card.queryAllByText(/^License · /).map(line => line.props.children);

/** Presses the download button and returns the text of the question. */
async function askDownload(view: ReturnType<typeof render>, id: string) {
  const question = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const button = view.getByTestId('recommended-download-' + id);
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.press(button);
  return question.mock.calls[0][1];
}

beforeEach(() => {
  resetOpenCategories();
  jest.clearAllMocks();
  jest.spyOn(DeviceInfo, 'getFreeDiskStorage').mockResolvedValue(100e9);
  (NativeHardwareInfo.getMemoryInfo as jest.Mock).mockResolvedValue({
    totalBytes: 11_650_000_000,
    availableBytes: 8e9,
    memAvailableBytes: 8e9,
    lowMemThresholdBytes: 256e6,
    lowMemory: false,
    processRssBytes: 100e6,
  });
  jest
    .spyOn(memoryService, 'readTotalMemory')
    .mockResolvedValue({state: 'read', bytes: 11_650_000_000});
  jest.spyOn(global, 'fetch').mockResolvedValue({
    ok: true,
    status: 206,
    headers: {get: () => null},
    text: async () => '',
  } as unknown as Response);
  Object.defineProperty(Platform, 'OS', {value: 'android', configurable: true});
  hfStore.clearError = jest.fn();
  runInAction(() => {
    modelStore.models = [];
    modelStore.engine = undefined;
    modelStore.activeModelId = undefined;
    modelStore.modelFolder.busy = false;
  });
});

afterEach(() => {
  hfStore.models = previousModels;
  hfStore.clearError = previousClear;
  Object.defineProperty(Platform, 'OS', {
    value: previousOS,
    configurable: true,
  });
  jest.restoreAllMocks();
});

it('names a licence for every model of the catalog', () => {
  expect(LIBRARY_CATALOG.filter(m => !m.license)).toEqual([]);
});

it('shows the licence of a catalog model in its details and before the download', async () => {
  const view = render(<SimpleModels />, options);
  await view.findByTestId('library-count');
  openCards(view);
  const card = within(view.getByTestId('recommended-card-' + entry.id));
  fireEvent.press(card.getAllByRole('button')[0]);

  const line = 'License · ' + catalogLicense;
  expect(licencesIn(card)).toEqual([line]);
  expect(await askDownload(view, entry.id)).toContain(line);
});

it.each([
  ['a named licence', ['gguf', 'license:llama3.2'], 'License · llama3.2'],
  ['own terms of the maker', ['license:other'], OTHER],
  ['no licence', ['gguf'], MISSING],
])(
  'shows %s of a search result before the download',
  async (_, tags, expected) => {
    const repo = repoWith(tags);
    hfStore.models = [repo];
    const view = render(<SimpleModels />, options);
    const field = view.getByLabelText('Search Hugging Face');
    fireEvent.changeText(field, 'unknown');
    fireEvent(field, 'submitEditing');
    fireEvent.press(await view.findByText(repo.id));
    await view.findByTestId('selected-repo');
    openCards(view);
    const id = repo.id + '/unknown-Q4_K_M.gguf';
    const card = within(view.getByTestId('search-card-' + id));
    fireEvent.press(card.getAllByRole('button')[0]);

    expect(licencesIn(card)).toEqual([expected]);
    expect(await askDownload(view, id)).toContain(expected);
  },
);

it('claims no missing licence for a file that is already on the phone', async () => {
  const mine: Model = createModel({
    id: 'mine',
    name: 'mine',
    filename: 'mine.gguf',
    size: 9e8,
    origin: ModelOrigin.LOCAL,
    isDownloaded: true,
  });
  runInAction(() => {
    modelStore.models = [mine];
  });
  const view = render(<SimpleModels />, options);
  await view.findByTestId('library-count');
  openCards(view);
  const card = within(view.getByTestId('local-card-mine'));
  fireEvent.press(card.getAllByRole('button')[0]);

  expect(licencesIn(card)).toEqual([]);
});
