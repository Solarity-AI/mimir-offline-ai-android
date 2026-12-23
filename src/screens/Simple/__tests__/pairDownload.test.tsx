import React from 'react';
import {Alert, Platform} from 'react-native';
import DeviceInfo from 'react-native-device-info';
import {runInAction} from 'mobx';
import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
} from '../../../../jest/test-utils';
import {mockHFModel1} from '../../../../jest/fixtures/models';
import {modelStore} from '../../../store';
import * as memoryService from '../../../services/memory';
import {hfAsModel} from '../../../utils';
import {LIBRARY_CATALOG, sizeTier} from '../../../utils/libraryCatalog';
import {
  requiredStorageBytes,
  toRecommendedDownloadPair,
} from '../../../utils/recommendedModels';
import type {ModelFile} from '../../../utils/types';
import {resetOpenCategories} from '../ModelLibrary';
import {SimpleModels} from '../Models';
import {download, fitFor, sizeLabel} from '../library';

// No real entry has a projector yet: 2 small ones get a sample projector.
jest.mock('../../../utils/libraryCatalog', () => {
  const actual = jest.requireActual('../../../utils/libraryCatalog');
  const [pair, text, huge] = actual.LIBRARY_CATALOG.filter(
    (entry: {tier: string}) => entry.tier === 'small',
  );
  const projector = {
    hfRepo: 'owner/sample-projector-GGUF',
    hfFilename: 'mmproj-F16.gguf',
    size: 2_000_000_000,
    sha256: 'b'.repeat(64),
    revision: '0123456789abcdef0123456789abcdef01234567',
  };
  return {
    ...actual,
    LIBRARY_CATALOG: [
      {...pair, projector},
      text,
      {...huge, projector: {...projector, size: 40_000_000_000}},
    ],
  };
});

const [pairEntry, textEntry, hugeEntry] = LIBRARY_CATALOG;
const projector = pairEntry.projector!;
const pairBytes = pairEntry.sizeBytes + projector.size;

const options = {
  withSafeArea: true,
  withNavigation: true,
  withBottomSheetProvider: true,
};
const previousOS = Platform.OS;
const previousVersion = Platform.Version;

beforeEach(() => {
  resetOpenCategories();
  jest.clearAllMocks();
  jest.spyOn(memoryService, 'readTotalMemory').mockResolvedValue({
    state: 'read',
    bytes: 11_650_000_000,
  });
  Object.defineProperty(Platform, 'OS', {value: 'android', configurable: true});
  Object.defineProperty(Platform, 'Version', {value: 37, configurable: true});
  runInAction(() => {
    modelStore.models = [];
    modelStore.engine = undefined;
    modelStore.libraryReady = true;
    modelStore.modelFolder.busy = false;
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

const button = (view: ReturnType<typeof render>, id: string) =>
  view.getByTestId('recommended-download-' + id);
const isDisabled = (view: ReturnType<typeof render>, id: string) =>
  button(view, id).props.accessibilityState.disabled;

async function openLibrary(freeBytes: number) {
  jest.spyOn(DeviceInfo, 'getFreeDiskStorage').mockResolvedValue(freeBytes);
  const view = render(<SimpleModels />, options);
  for (const cards of [/^category-card-/, /^size-card-/]) {
    for (const card of await view.findAllByTestId(cards)) {
      if (!card.props.accessibilityState?.expanded) fireEvent.press(card);
    }
  }
  await waitFor(() => expect(isDisabled(view, textEntry.id)).toBe(false));
  return view;
}

async function tapDownload(id: string) {
  const confirm = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await openLibrary(500_000_000_000);
  fireEvent.press(button(view, id));
  await act(async () => {
    await confirm.mock.calls[0][2]
      ?.find(a => a.text === 'Download')
      ?.onPress?.();
  });
  expect(modelStore.downloadHFModel).toHaveBeenCalledTimes(1);
  const [repo, file, choice] = (modelStore.downloadHFModel as jest.Mock).mock
    .calls[0];
  return {
    file,
    choice,
    question: confirm.mock.calls[0][1],
    hashes: repo.siblings.map((f: ModelFile) => f.lfs?.oid),
  };
}

it('downloads the chat file and its projector with 1 tap', async () => {
  const {file, choice, question, hashes} = await tapDownload(pairEntry.id);

  expect(file.rfilename).toBe(pairEntry.hfFilename);
  expect(hashes).toEqual([pairEntry.sha256, projector.sha256]);
  expect(choice).toEqual({enableVision: true});
  expect(question).toContain(sizeLabel(pairBytes));
});

it('downloads a text model as 1 file', async () => {
  const {choice, question, hashes} = await tapDownload(textEntry.id);

  expect(hashes).toEqual([textEntry.sha256]);
  expect(choice).toEqual({enableVision: false});
  expect(question).toContain(sizeLabel(textEntry.sizeBytes));
});

it('shows the bytes of the 2 files on the row and keeps it in the size card of the chat file', async () => {
  const view = await openLibrary(500_000_000_000);

  expect(sizeTier(pairEntry.sizeBytes)).toBe('small');
  expect(sizeTier(pairBytes)).not.toBe('small');
  const card = within(view.getByTestId(pairEntry.category + '-small'));
  const row = within(card.getByTestId('recommended-card-' + pairEntry.id));
  expect(
    row.getByText(new RegExp((pairBytes / 1e9).toFixed(1) + ' GB')),
  ).toBeTruthy();
});

it('needs free storage for the 2 files', async () => {
  const chatOnly = requiredStorageBytes(
    Math.max(pairEntry.sizeBytes, textEntry.sizeBytes),
  );
  const view = await openLibrary(chatOnly + 100_000_000);

  expect(isDisabled(view, pairEntry.id)).toBe(true);
});

it('counts the projector when it checks that a model fits the phone', async () => {
  const view = await openLibrary(500_000_000_000);

  expect(isDisabled(view, pairEntry.id)).toBe(false);
  expect(isDisabled(view, hugeEntry.id)).toBe(true);

  const {hfModel, modelFile} = toRecommendedDownloadPair(pairEntry);
  const fit = fitFor(hfAsModel(hfModel, modelFile));
  expect(fit.weightsBytes).toBe(pairEntry.sizeBytes);
  expect(fit.totalDownloadBytes).toBe(pairBytes);
});

it('keeps a search result from a repository with a projector at 1 file', async () => {
  const [file] = mockHFModel1.siblings;
  const repo = {
    ...mockHFModel1,
    siblings: [
      file,
      {rfilename: 'mmproj-F16.gguf', size: 1, ggufRole: 'projector' as const},
    ],
  };

  await download(repo, file);

  expect(modelStore.downloadHFModel).toHaveBeenCalledWith(repo, file, {
    enableVision: false,
  });
});
