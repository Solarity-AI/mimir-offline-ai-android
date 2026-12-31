import React from 'react';
import {Alert, Platform} from 'react-native';
import {runInAction} from 'mobx';
import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
} from '../../../../jest/test-utils';
import {createModel} from '../../../../jest/fixtures/models';
import {modelStore, uiStore} from '../../../store';
import NativeHardwareInfo from '../../../specs/NativeHardwareInfo';
import * as memoryService from '../../../services/memory';
import {ModelOrigin, type Model} from '../../../utils/types';
import {LIBRARY_CATALOG} from '../../../utils/libraryCatalog';
import {SimpleModels} from '../Models';
import {resetOpenCategories} from '../ModelLibrary';

// The catalog gets its test records later, so the 1st entry gets 2 of them here
// and the others get none.
jest.mock('../../../utils/libraryCatalog', () => {
  const actual = jest.requireActual('../../../utils/libraryCatalog');
  const records = [
    {device: 'Pixel 10', date: '2026-12-22', tokensPerSecond: 9.46},
    {device: 'Galaxy A15', date: '2027-01-01', tokensPerSecond: 4},
  ];
  return {
    ...actual,
    LIBRARY_CATALOG: actual.LIBRARY_CATALOG.map((entry: object, i: number) => ({
      ...entry,
      testedOn: i ? undefined : records,
    })),
  };
});

const options = {
  withSafeArea: true,
  withNavigation: true,
  withBottomSheetProvider: true,
};
const previousOS = Platform.OS;
const previousVersion = Platform.Version;
const [testedEntry, otherEntry] = LIBRARY_CATALOG;
const TESTED = /^Tested on /;
const NOT_VERIFIED = /Not verified with Mimir/;
const inEnglish = [
  'Tested on Pixel 10 · Dec 22, 2026 · 9.5 tokens/s',
  'Tested on Galaxy A15 · Jan 1, 2027 · 4.0 tokens/s',
];

const setLanguage = (language: string) => {
  (uiStore as {language: string}).language = language;
};
const local = (extra: Partial<Model>) =>
  createModel({
    id: 'mine',
    name: 'mine',
    filename: 'mine.gguf',
    size: 9e8,
    origin: ModelOrigin.LOCAL,
    isDownloaded: true,
    ...extra,
  });

/** Opens the page and the details of 1 model. */
async function openDetails(id: string, models: Model[] = []) {
  runInAction(() => {
    modelStore.models = models;
  });
  const view = render(<SimpleModels />, options);
  await view.findByTestId('library-count');
  for (const cards of [/^category-card-/, /^size-card-/])
    for (const card of view.getAllByTestId(cards)) fireEvent.press(card);
  const card = within(view.getByTestId(id));
  fireEvent.press(card.getAllByRole('button')[0]);
  const lines = card
    .queryAllByText(TESTED)
    .map(line => [line.props.children].flat().join(''));
  return {view, card, lines};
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
    modelStore.engine = undefined;
    modelStore.lastUsedModelId = undefined;
    modelStore.libraryReady = true;
    modelStore.lastLoadCrash = false;
    modelStore.modelLoadError = null;
    modelStore.activeModelId = undefined;
    modelStore.loadStats = [];
    modelStore.modelFolder.busy = false;
    modelStore.modelFolder.progress = undefined;
  });
});

afterEach(() => {
  setLanguage('en');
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

it('shows 1 line per device that passed and not the unverified text', async () => {
  const {card, lines} = await openDetails('recommended-card-' + testedEntry.id);
  expect(lines).toEqual(inEnglish);
  expect(card.queryByText(NOT_VERIFIED)).toBeNull();
});

it.each([
  ['es', '22 dic 2026', '9,5'],
  ['pt_BR', '22 de dez. de 2026', '9,5'],
  ['zh_Hant', '2026年12月22日', '9.5'],
])(
  'writes the date and the speed the way the app language %s does',
  async (language, date, speed) => {
    setLanguage(language);
    const {lines} = await openDetails('recommended-card-' + testedEntry.id);
    expect(lines[0]).toBe(`Tested on Pixel 10 · ${date} · ${speed} tokens/s`);
  },
);

it('keeps the unverified text on a catalog model without records', async () => {
  const {card, lines} = await openDetails('recommended-card-' + otherEntry.id);
  expect(lines).toEqual([]);
  expect(card.getByText(NOT_VERIFIED)).toBeTruthy();
});

it('keeps the unverified text on a file outside the catalog', async () => {
  const {card, lines} = await openDetails('local-card-mine', [local({})]);
  expect(lines).toEqual([]);
  expect(card.getByText(NOT_VERIFIED)).toBeTruthy();
});

it('shows how the model did on this phone, the way the app language writes it', async () => {
  const stats = {
    modelId: 'mine',
    backend: 'cpu' as const,
    nGpuLayers: 0,
    nCtx: 4096,
    loadMs: 2340,
    answers: 0,
  };
  runInAction(() => {
    modelStore.loadStats = [stats];
  });
  const {card} = await openDetails('local-card-mine', [local({})]);
  expect(card.getByText('Last load on this phone: 2.3 s')).toBeTruthy();
  expect(card.queryByTestId('phone-speed')).toBeNull();

  act(() =>
    runInAction(() => {
      setLanguage('es');
      modelStore.loadStats = [{...stats, tokensPerSecond: 12.46, answers: 3}];
    }),
  );
  expect(
    card.getByText('Average speed on this phone: 12,5 tokens/s'),
  ).toBeTruthy();
});

it('shows no numbers of this phone before the first load', async () => {
  const {card} = await openDetails('local-card-mine', [local({})]);
  expect(card.queryByTestId('phone-load')).toBeNull();
});

it('counts a downloaded file as tested only when its hash proves it', async () => {
  const {hfFilename: filename, sizeBytes: size, sha256: hash} = testedEntry;
  const proven = await openDetails('local-card-mine', [
    local({filename, size, hash}),
  ]);
  expect(proven.lines).toEqual(inEnglish);
  expect(proven.card.queryByText(NOT_VERIFIED)).toBeNull();
  proven.view.unmount();

  resetOpenCategories();
  const sameName = await openDetails('local-card-mine', [
    local({filename, size, hash: undefined, hfModelFile: undefined}),
  ]);
  expect(sameName.lines).toEqual([]);
  expect(sameName.card.getByText(NOT_VERIFIED)).toBeTruthy();
});

it('asks before a download without the unverified text only for a tested model', async () => {
  const question = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const {view} = await openDetails('recommended-card-' + testedEntry.id);
  for (const {id} of [testedEntry, otherEntry]) {
    const download = view.getByTestId('recommended-download-' + id);
    await waitFor(() => expect(download).toBeEnabled());
    fireEvent.press(download);
  }
  const [tested, other] = question.mock.calls.map(([, message]) => message);
  expect(tested).not.toMatch(NOT_VERIFIED);
  expect(tested).toMatch(/free/);
  expect(other).toMatch(NOT_VERIFIED);
});
