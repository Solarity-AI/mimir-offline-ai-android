import React from 'react';
import {Platform, Text} from 'react-native';
import {runInAction} from 'mobx';
import {createDrawerNavigator} from '@react-navigation/drawer';
import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
} from '../../../../jest/test-utils';
import {createModel} from '../../../../jest/fixtures/models';
import {modelStore} from '../../../store';
import {ModelOrigin} from '../../../utils/types';
import {LIBRARY_CATALOG} from '../../../utils/libraryCatalog';
import {SimpleChat} from '../Chat';
import {SimpleHistory} from '../History';
import {SimpleModels} from '../Models';
import {resetOpenCategories} from '../ModelLibrary';

// The kinds of the real catalog change over time, so every entry gets a fixed
// one: 2 image, 1 audio and 1 image + audio model, the other 29 text only.
jest.mock('../../../utils/libraryCatalog', () => {
  const actual = jest.requireActual('../../../utils/libraryCatalog');
  const kinds: Record<number, string[]> = {
    0: ['text', 'image'],
    1: ['text', 'audio'],
    10: ['text', 'image', 'audio'],
    30: ['text', 'image'],
  };
  return {
    ...actual,
    LIBRARY_CATALOG: actual.LIBRARY_CATALOG.map((entry: object, i: number) => ({
      ...entry,
      kindsIn: kinds[i] ?? ['text'],
    })),
  };
});
jest.mock('../../../hooks/useChatSession', () => ({
  useChatSession: () => ({
    handleSendPress: jest.fn(),
    handleStopPress: jest.fn(),
  }),
}));
jest.mock('../../../hooks/useVoiceCapture', () => ({
  useVoiceCapture: () => ({
    start: jest.fn(),
    cancel: jest.fn(),
    stop: jest.fn(),
  }),
}));

const previousOS = Platform.OS;
const previousVersion = Platform.Version;
const previousStatus = modelStore.getProjectionModelStatus;
const fixedKinds = LIBRARY_CATALOG.map(entry => entry.kindsIn);
const ROWS = /^(recommended|local|search)-card-/;
const cards = ['uncensored', 'censored'].flatMap(category =>
  ['small', 'medium', 'large'].map(size => category + '-' + size),
);

const Drawer = createDrawerNavigator();
const Settings = () => <Text>App preferences</Text>;
let address: unknown;
const Models = ({route}: {route: {params?: object}}) => {
  address = (route.params as {kinds?: string} | undefined)?.kinds;
  return <SimpleModels />;
};

/** The page inside the app's own kind of navigator, with its real drawer. */
async function openPage(initialParams?: {kinds: string}) {
  const view = render(
    <Drawer.Navigator
      initialRouteName="Models"
      screenOptions={{headerShown: false}}
      drawerContent={props => <SimpleHistory {...props} />}>
      <Drawer.Screen name="Chat" component={SimpleChat} />
      <Drawer.Screen
        name="Models"
        component={Models}
        initialParams={initialParams}
      />
      <Drawer.Screen name="Settings" component={Settings} />
    </Drawer.Navigator>,
    {withSafeArea: true, withNavigation: true, withBottomSheetProvider: true},
  );
  await view.findByTestId('library-count');
  return view;
}

type View = Awaited<ReturnType<typeof openPage>>;
const tap = (view: View, id: string) => fireEvent.press(view.getByTestId(id));
const count = (view: View) => view.getByTestId('library-count').props.children;
const rows = (view: View) =>
  view
    .queryAllByTestId(ROWS)
    .map(row => row.props.testID)
    .sort();
const chosen = (view: View) =>
  view
    .getAllByTestId(/^kind-chip-/)
    .filter(chip => chip.props.accessibilityState.checked)
    .map(chip => chip.props.testID.replace('kind-chip-', ''));
const isOpen = (view: View, id: string) =>
  view.getByTestId(id).props.accessibilityState.expanded;
/** Gives every catalog model kinds of its own, or text only without a list. */
const setCatalogKinds = (kinds?: typeof fixedKinds) =>
  LIBRARY_CATALOG.forEach((entry, i) => {
    entry.kindsIn = kinds ? kinds[i] : ['text'];
  });
const rowsWith = (match: (kinds: readonly string[]) => boolean) =>
  LIBRARY_CATALOG.filter(entry => match(entry.kindsIn ?? []))
    .map(entry => 'recommended-card-' + entry.id)
    .sort();

beforeEach(() => {
  resetOpenCategories();
  jest.clearAllMocks();
  setCatalogKinds(fixedKinds);
  address = undefined;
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
  modelStore.getProjectionModelStatus = previousStatus;
  Object.defineProperty(Platform, 'OS', {
    value: previousOS,
    configurable: true,
  });
  Object.defineProperty(Platform, 'Version', {
    value: previousVersion,
    configurable: true,
  });
});

it('leaves only the models that take every chosen kind and counts them', async () => {
  const view = await openPage();
  expect(count(view)).toBe('33 of 33');
  expect(chosen(view)).toEqual([]);

  tap(view, 'kind-chip-image');
  expect(count(view)).toBe('3 of 33');
  expect(rows(view)).toEqual(rowsWith(kinds => kinds.includes('image')));

  tap(view, 'kind-chip-audio');
  expect(chosen(view)).toEqual(['image', 'audio']);
  expect(count(view)).toBe('1 of 33');
  expect(rows(view)).toEqual(
    rowsWith(kinds => kinds.includes('image') && kinds.includes('audio')),
  );
});

it('replaces the other kinds with Text only and the other way round', async () => {
  const view = await openPage();
  tap(view, 'kind-chip-image');
  tap(view, 'kind-chip-audio');
  tap(view, 'kind-chip-text');
  expect(chosen(view)).toEqual(['text']);
  expect(count(view)).toBe('29 of 33');
  expect(rows(view)).toEqual(rowsWith(kinds => kinds.length === 1));

  tap(view, 'kind-chip-audio');
  expect(chosen(view)).toEqual(['audio']);
  expect(count(view)).toBe('2 of 33');
});

it('keeps the choice in the address of the page and starts from it', async () => {
  const first = await openPage();
  tap(first, 'kind-chip-audio');
  tap(first, 'kind-chip-image');
  expect(address).toBe('image,audio');
  tap(first, 'kind-chip-image');
  tap(first, 'kind-chip-audio');
  expect(address).toBeUndefined();
  expect(count(first)).toBe('33 of 33');
  first.unmount();

  const second = await openPage({kinds: 'image'});
  expect(chosen(second)).toEqual(['image']);
  expect(count(second)).toBe('3 of 33');
  expect(rows(second)).toHaveLength(3);
});

it.each(['drawer-item-models', 'switch-model'])(
  'keeps the choice after a visit to the chat and a return with %s',
  async wayBack => {
    const view = await openPage();
    tap(view, 'kind-chip-image');
    fireEvent.press(view.getByLabelText('Back to chat'));
    const link = await view.findByTestId(wayBack);
    fireEvent.press(link);
    await waitFor(() => expect(chosen(view)).toEqual(['image']));
    expect(address).toBe('image');
    expect(count(view)).toBe('3 of 33');
  },
);

it('needs a match in the search text and in the filter', async () => {
  const view = await openPage();
  const [image, audio] = LIBRARY_CATALOG;
  const search = view.getByLabelText('Search Hugging Face');
  tap(view, 'kind-chip-image');
  fireEvent.changeText(search, image.hfFilename);
  expect(rows(view)).toEqual(['recommended-card-' + image.id]);
  expect(count(view)).toBe('1 of 33');
  fireEvent.changeText(search, audio.hfFilename);
  expect(rows(view)).toEqual([]);
  expect(count(view)).toBe('0 of 33');
  tap(view, 'kind-chip-image');
  expect(rows(view)).toEqual(['recommended-card-' + audio.id]);
});

it('opens the cards with a match and brings back the ones opened by hand', async () => {
  const view = await openPage();
  tap(view, 'category-card-censored');
  tap(view, 'size-card-censored-large');
  const byHand = rows(view);
  expect(byHand).toHaveLength(1);

  tap(view, 'kind-chip-image');
  expect(isOpen(view, 'size-card-uncensored-small')).toBe(true);
  expect(isOpen(view, 'size-card-uncensored-medium')).toBe(true);
  expect(isOpen(view, 'size-card-uncensored-large')).toBe(false);
  expect(isOpen(view, 'size-card-censored-small')).toBe(true);
  expect(isOpen(view, 'size-card-censored-large')).toBe(false);

  tap(view, 'kind-chip-image');
  expect(isOpen(view, 'category-card-uncensored')).toBe(false);
  expect(isOpen(view, 'category-card-censored')).toBe(true);
  expect(isOpen(view, 'size-card-censored-large')).toBe(true);
  expect(rows(view)).toEqual(byHand);
});

it('says that no model matches and clears the filter in 1 tap', async () => {
  const view = await openPage({kinds: 'image,video'});
  expect(count(view)).toBe('0 of 33');
  expect(rows(view)).toEqual([]);
  expect(view.getByText('No models match this filter.')).toBeTruthy();
  tap(view, 'kind-filter-clear');
  expect(chosen(view)).toEqual([]);
  expect(address).toBeUndefined();
  expect(count(view)).toBe('33 of 33');
  expect(view.queryByText('No models match this filter.')).toBeNull();
});

it.each([undefined, 'image', 'text'])(
  'shows no filter while every model takes text only (address: %s)',
  async kinds => {
    setCatalogKinds();
    const view = await openPage(kinds ? {kinds} : undefined);
    expect(view.queryAllByTestId(/^kind-/)).toEqual([]);
    expect(view.queryByText('No models match this filter.')).toBeNull();
    expect(count(view)).toBe('33 of 33');

    // The cards open and close by hand, as on a page without a choice.
    const card = 'category-card-censored';
    expect(isOpen(view, card)).toBe(false);
    tap(view, card);
    tap(view, 'size-card-censored-large');
    expect(rows(view)).toHaveLength(1);
    tap(view, card);
    expect(isOpen(view, card)).toBe(false);
  },
);

it('shows the filter for 1 own file that takes images and drops it with the file', async () => {
  setCatalogKinds();
  modelStore.getProjectionModelStatus = jest.fn(() => ({
    isAvailable: true,
    state: 'downloaded' as const,
  }));
  runInAction(() => {
    modelStore.models = [
      createModel({
        id: 'seeing',
        filename: 'seeing.gguf',
        size: 9e8,
        origin: ModelOrigin.LOCAL,
        isDownloaded: true,
      }),
    ];
  });
  const view = await openPage();
  expect(
    view.getAllByTestId(/^kind-chip-/).map(chip => chip.props.testID),
  ).toEqual(['text', 'image', 'audio', 'video'].map(k => 'kind-chip-' + k));
  tap(view, 'kind-chip-image');
  expect(count(view)).toBe('1 of 34');
  expect(rows(view)).toEqual(['local-card-seeing']);

  // Without the file no chip is left to clear the choice, so it hides nothing.
  act(() => runInAction(() => (modelStore.models = [])));
  expect(address).toBe('image');
  expect(view.queryAllByTestId(/^kind-chip-/)).toEqual([]);
  expect(count(view)).toBe('33 of 33');
});

it.each(['text', 'image', 'audio'])(
  'shows no model outside the 6 cards with the filter %s',
  async kinds => {
    const view = await openPage({kinds});
    const inside = cards.flatMap(card => {
      const box = view.queryByTestId(card);
      return box
        ? within(box)
            .queryAllByTestId(ROWS)
            .map(row => row.props.testID)
        : [];
    });
    expect(inside.length).toBeGreaterThan(0);
    expect(inside.sort()).toEqual(rows(view));
  },
);
