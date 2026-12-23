import React from 'react';
import {Platform} from 'react-native';
import {runInAction} from 'mobx';
import {fireEvent, render, within} from '../../../../jest/test-utils';
import {createModel} from '../../../../jest/fixtures/models';
import {modelStore} from '../../../store';
import en from '../../../locales/en.json';
import {ModelOrigin, type Model} from '../../../utils/types';
import {LIBRARY_CATALOG} from '../../../utils/libraryCatalog';
import {badgesFor} from '../../../utils/modelKinds';
import {SimpleModels} from '../Models';
import {resetOpenCategories} from '../ModelLibrary';

// The kinds of the real catalog change over time, so 5 entries get fixed ones.
jest.mock('../../../utils/libraryCatalog', () => {
  const actual = jest.requireActual('../../../utils/libraryCatalog');
  const samples = [
    {kindsIn: ['text'], thinking: 'none', tools: false},
    {kindsIn: ['text', 'image'], thinking: 'switch', tools: false},
    {kindsIn: ['text', 'audio'], thinking: 'none', tools: true},
    {
      kindsIn: ['video', 'audio', 'image', 'text'],
      thinking: 'always',
      tools: true,
    },
    {kindsIn: undefined, thinking: undefined, tools: undefined},
  ];
  return {
    ...actual,
    LIBRARY_CATALOG: actual.LIBRARY_CATALOG.map((entry: object, i: number) => ({
      ...entry,
      ...samples[i],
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
const previousStatus = modelStore.getProjectionModelStatus;

type View = ReturnType<typeof render>;
const openAll = (view: View) => {
  for (const cards of [/^category-card-/, /^size-card-/])
    for (const card of view.getAllByTestId(cards)) fireEvent.press(card);
};
const badgesOn = (view: View, id: string) =>
  within(view.getByTestId(id))
    .getAllByTestId(/^kind-badge-/)
    .map(badge => badge.props.children);
const labelOf = (view: View, id: string): string =>
  within(view.getByTestId(id)).getAllByRole('button')[0].props
    .accessibilityLabel;

const local = (id: string, extra: Partial<Model> = {}) =>
  createModel({
    id,
    name: id,
    filename: id + '.gguf',
    size: 9e8,
    origin: ModelOrigin.LOCAL,
    isDownloaded: true,
    ...extra,
  });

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

it('shows the kinds, Thinking and Tools of a catalog model in 1 fixed order', async () => {
  const view = render(<SimpleModels />, options);
  await view.findByText('33 of 33');
  openAll(view);
  const shown = LIBRARY_CATALOG.slice(0, 5).map(entry =>
    badgesOn(view, 'recommended-card-' + entry.id),
  );
  expect(shown).toEqual([
    ['Text'],
    ['Text', 'Image', 'Thinking'],
    ['Text', 'Audio', 'Tools'],
    ['Text', 'Image', 'Audio', 'Video', 'Thinking', 'Tools'],
    ['Text'],
  ]);
});

it('names the same badges in the accessibility label of every card', async () => {
  const view = render(<SimpleModels />, options);
  await view.findByText('33 of 33');
  openAll(view);
  for (const entry of LIBRARY_CATALOG) {
    const id = 'recommended-card-' + entry.id;
    const names = badgesFor(entry).map(badge => en.models.kinds[badge]);
    expect(badgesOn(view, id)).toEqual(names);
    const label = labelOf(view, id);
    expect(label.startsWith(entry.displayName + ', ')).toBe(true);
    expect(label.split(', ').slice(-names.length)).toEqual(names);
  }
});

it('gets the kinds of every real catalog model from the catalog file', () => {
  const real: typeof LIBRARY_CATALOG = jest.requireActual(
    '../../../utils/libraryCatalog',
  ).LIBRARY_CATALOG;
  expect(real).toHaveLength(LIBRARY_CATALOG.length);
  for (const entry of real) {
    expect(entry.kindsIn).toContain('text');
    expect(badgesFor(entry)[0]).toBe('text');
  }
});

it('keeps the badges of a catalog model after its download', async () => {
  const entry = LIBRARY_CATALOG[1];
  runInAction(() => {
    modelStore.models = [
      local('downloaded', {
        filename: entry.hfFilename,
        size: entry.sizeBytes,
        hash: entry.sha256,
      }),
    ];
  });
  const view = render(<SimpleModels />, options);
  await view.findByText('33 of 33');
  openAll(view);
  expect(badgesOn(view, 'local-card-downloaded')).toEqual([
    'Text',
    'Image',
    'Thinking',
  ]);
});

it('shows Image on a file outside the catalog only when its projector is on the phone', async () => {
  const states = {
    plain: 'not_needed',
    seeing: 'downloaded',
    half: 'downloading',
    blind: 'missing',
  } as const;
  modelStore.getProjectionModelStatus = jest.fn(({id}: Model) => ({
    isAvailable: id !== 'blind',
    state: states[id as keyof typeof states],
  }));
  runInAction(() => {
    modelStore.models = Object.keys(states).map(id =>
      local(id, {supportsMultimodal: id !== 'plain'}),
    );
  });
  const view = render(<SimpleModels />, options);
  await view.findByText('37 of 37');
  openAll(view);
  expect(badgesOn(view, 'local-card-plain')).toEqual(['Text']);
  expect(badgesOn(view, 'local-card-seeing')).toEqual(['Text', 'Image']);
  expect(badgesOn(view, 'local-card-half')).toEqual(['Text']);
  expect(badgesOn(view, 'local-card-blind')).toEqual(['Text']);
  expect(labelOf(view, 'local-card-seeing')).toMatch(/, Text, Image$/);
  expect(labelOf(view, 'local-card-blind')).toMatch(/, Text$/);
});
