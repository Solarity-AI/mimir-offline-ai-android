import React from 'react';
import {Platform} from 'react-native';
import {runInAction} from 'mobx';
import {fireEvent, render, within} from '../../../../jest/test-utils';
import {createModel} from '../../../../jest/fixtures/models';
import {modelStore} from '../../../store';
import {ModelOrigin} from '../../../utils/types';
import {
  entriesOutsideCards,
  LIBRARY_CATALOG,
  sizeTier,
} from '../../../utils/libraryCatalog';
import {
  RECOMMENDED_DEFAULT_MODELS,
  VERIFIED_MODELS,
} from '../../../utils/recommendedModels';
import {SimpleModels} from '../Models';
import {isUncensoredModel} from '../library';
import {resetOpenCategories} from '../ModelLibrary';

const options = {
  withSafeArea: true,
  withNavigation: true,
  withBottomSheetProvider: true,
};
const previousOS = Platform.OS;
const previousVersion = Platform.Version;

const categories = ['uncensored', 'censored'] as const;
const sizes = ['small', 'medium', 'large'] as const;
const cards = categories.flatMap(category =>
  sizes.map(size => category + '-' + size),
);
const ROWS = /^(recommended|local|search)-card-/;

type View = ReturnType<typeof render>;
const rows = (view: View) =>
  view.queryAllByTestId(ROWS).map(row => row.props.testID);
const rowsIn = (view: View, card: string) =>
  within(view.getByTestId(card))
    .queryAllByTestId(ROWS)
    .map(row => row.props.testID);
const isOpen = (view: View, id: string) =>
  view.getByTestId(id).props.accessibilityState.expanded;
const openCategories = (view: View) => {
  for (const category of categories)
    fireEvent.press(view.getByTestId('category-card-' + category));
};
const openAll = (view: View) => {
  openCategories(view);
  for (const card of cards)
    fireEvent.press(view.getByTestId('size-card-' + card));
};

beforeEach(() => {
  resetOpenCategories();
  jest.clearAllMocks();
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
});

it('keeps all 6 size cards closed when their category opens', async () => {
  const view = render(<SimpleModels />, options);
  await view.findByText('33 of 33');
  expect(view.queryAllByTestId(/^size-card-/)).toHaveLength(0);
  openCategories(view);
  expect(
    view.getAllByTestId(/^size-card-/).map(card => card.props.testID),
  ).toEqual(cards.map(card => 'size-card-' + card));
  for (const card of cards)
    expect(isOpen(view, 'size-card-' + card)).toBe(false);
  expect(rows(view)).toHaveLength(0);
  expect(
    view.getByTestId('size-card-uncensored-small').props.accessibilityLabel,
  ).toBe('Small, For phones with 6 GB memory, 10 models · 0 downloaded');
});

it('shows every model of a size and only those on tap', async () => {
  const view = render(<SimpleModels />, options);
  await view.findByText('33 of 33');
  fireEvent.press(view.getByTestId('category-card-uncensored'));
  fireEvent.press(view.getByTestId('size-card-uncensored-small'));
  const expected = LIBRARY_CATALOG.filter(
    entry => entry.category === 'uncensored' && entry.tier === 'small',
  ).map(entry => 'recommended-card-' + entry.id);
  expect(expected).toHaveLength(10);
  expect(rows(view).sort()).toEqual(expected.sort());
  expect(isOpen(view, 'size-card-uncensored-medium')).toBe(false);
  expect(isOpen(view, 'size-card-uncensored-large')).toBe(false);
});

it('closes a size card on a second tap and remembers open cards only until the next app start', async () => {
  const first = render(<SimpleModels />, options);
  await first.findByText('33 of 33');
  fireEvent.press(first.getByTestId('category-card-uncensored'));
  fireEvent.press(first.getByTestId('size-card-uncensored-small'));
  fireEvent.press(first.getByTestId('size-card-uncensored-medium'));
  expect(rows(first)).toHaveLength(20);
  fireEvent.press(first.getByTestId('size-card-uncensored-small'));
  expect(isOpen(first, 'size-card-uncensored-small')).toBe(false);
  expect(rows(first)).toHaveLength(10);
  first.unmount();

  const second = render(<SimpleModels />, options);
  await second.findByText('33 of 33');
  expect(isOpen(second, 'size-card-uncensored-medium')).toBe(true);
  expect(rows(second)).toHaveLength(10);
  second.unmount();

  resetOpenCategories();
  const restarted = render(<SimpleModels />, options);
  await restarted.findByText('33 of 33');
  openCategories(restarted);
  expect(rows(restarted)).toHaveLength(0);
});

it('opens only the category and size card that hold a search match', async () => {
  const view = render(<SimpleModels />, options);
  await view.findByText('33 of 33');
  const search = view.getByLabelText('Search Hugging Face');
  fireEvent.changeText(search, 'Luciole');
  expect(isOpen(view, 'category-card-uncensored')).toBe(true);
  expect(isOpen(view, 'category-card-censored')).toBe(false);
  expect(isOpen(view, 'size-card-uncensored-small')).toBe(true);
  expect(isOpen(view, 'size-card-uncensored-medium')).toBe(false);
  expect(isOpen(view, 'size-card-uncensored-large')).toBe(false);
  expect(rows(view)).toHaveLength(1);
  fireEvent.changeText(search, '');
  expect(isOpen(view, 'category-card-uncensored')).toBe(false);
  expect(rows(view)).toHaveLength(0);
  fireEvent.press(view.getByTestId('category-card-uncensored'));
  expect(isOpen(view, 'size-card-uncensored-small')).toBe(false);
});

it('shows every catalog model in exactly 1 of the 6 cards', async () => {
  const view = render(<SimpleModels />, options);
  await view.findByText('33 of 33');
  openAll(view);
  for (const entry of LIBRARY_CATALOG) {
    const id = 'recommended-card-' + entry.id;
    expect(cards.filter(card => rowsIn(view, card).includes(id))).toEqual([
      entry.category + '-' + entry.tier,
    ]);
  }
  expect(cards.flatMap(card => rowsIn(view, card))).toEqual(rows(view));
  expect(rows(view)).toHaveLength(LIBRARY_CATALOG.length);
});

it('keeps a downloaded censored catalog file in the Censored card', async () => {
  const censored = LIBRARY_CATALOG.filter(
    entry => entry.category === 'censored',
  );
  const downloaded = censored.map(entry =>
    createModel({
      id: entry.id,
      name: entry.displayName,
      filename: entry.hfFilename,
      size: entry.sizeBytes,
      hash: entry.sha256,
      origin: ModelOrigin.HF,
      isDownloaded: true,
    }),
  );
  // The chat screen and a file outside the catalog depend on this alone.
  expect(downloaded.filter(isUncensoredModel).map(model => model.id)).toEqual(
    [],
  );
  runInAction(() => {
    modelStore.models = downloaded;
  });
  const view = render(<SimpleModels />, options);
  await view.findByText('33 of 33');
  openAll(view);
  for (const entry of censored) {
    const id = 'local-card-' + entry.id;
    expect(cards.filter(card => rowsIn(view, card).includes(id))).toEqual([
      'censored-' + entry.tier,
    ]);
  }
});

it('rejects a catalog entry without a category or size', () => {
  expect(entriesOutsideCards(LIBRARY_CATALOG)).toEqual([]);
  const [entry] = LIBRARY_CATALOG;
  const broken = [
    {...entry, category: undefined},
    {...entry, sizeBytes: undefined},
    {...entry, sizeBytes: NaN},
    {...entry, tier: undefined},
  ];
  expect(entriesOutsideCards([entry, ...broken])).toEqual(broken);
  const listed = new Set(LIBRARY_CATALOG.map(model => model.sha256));
  expect(VERIFIED_MODELS.filter(model => !listed.has(model.sha256))).toEqual(
    [],
  );
});

it('puts an unknown model file in exactly 1 of the 6 cards', async () => {
  const local = (id: string, size: number) =>
    createModel({
      id,
      name: id,
      filename: id + '.gguf',
      size,
      origin: ModelOrigin.LOCAL,
      isDownloaded: true,
    });
  // The starter picks of the chat screen that the catalog does not list.
  const listed = new Set(LIBRARY_CATALOG.map(model => model.sha256));
  const starters = RECOMMENDED_DEFAULT_MODELS.filter(
    model => !listed.has(model.sha256),
  );
  const expected: Record<string, string> = {
    ...Object.fromEntries(
      starters.map(model => [
        model.id,
        'uncensored-' + sizeTier(model.sizeBytes),
      ]),
    ),
    'mystery-heretic': 'uncensored-small',
    mystery: 'censored-medium',
    'mystery-huge': 'censored-large',
    'mystery-no-size': 'censored-small',
  };
  runInAction(() => {
    modelStore.models = [
      local('mystery-heretic', 9e8),
      local('mystery', 2e9),
      local('mystery-huge', 40e9),
      local('mystery-no-size', 0),
      ...starters.map(model => local(model.id, model.sizeBytes)),
    ];
  });
  const view = render(<SimpleModels />, options);
  const total = 37 + starters.length;
  await view.findByText(total + ' of ' + total);
  openAll(view);
  for (const [id, card] of Object.entries(expected)) {
    expect(
      cards.filter(name => rowsIn(view, name).includes('local-card-' + id)),
    ).toEqual([card]);
  }
  expect(
    view.getByTestId('size-card-censored-medium').props.accessibilityLabel,
  ).toContain('2 models · 1 downloaded');
});
