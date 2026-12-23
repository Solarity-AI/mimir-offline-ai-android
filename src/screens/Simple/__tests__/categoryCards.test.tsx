import React from 'react';
import {Platform} from 'react-native';
import {runInAction} from 'mobx';
import {fireEvent, render} from '../../../../jest/test-utils';
import {modelStore} from '../../../store';
import {SimpleModels} from '../Models';
import {resetOpenCategories} from '../ModelLibrary';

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

const models = (view: ReturnType<typeof render>) =>
  view.queryAllByTestId(/^recommended-card-/);

const openSizes = (view: ReturnType<typeof render>) => {
  for (const card of view.getAllByTestId(/^size-card-/)) fireEvent.press(card);
};

it('keeps every model category closed when the screen opens', async () => {
  const view = render(<SimpleModels />, options);
  await view.findByText('33 of 33');
  expect(models(view)).toHaveLength(0);
  expect(
    view.getByTestId('category-card-uncensored').props.accessibilityState
      .expanded,
  ).toBe(false);
  expect(
    view.getByTestId('category-card-censored').props.accessibilityState
      .expanded,
  ).toBe(false);
  expect(view.getByText('30 models')).toBeTruthy();
  expect(view.getByText('3 models')).toBeTruthy();
  expect(view.getAllByText('0 downloaded')).toHaveLength(2);
});

it('opens a category on tap and shows every model in it', async () => {
  const view = render(<SimpleModels />, options);
  await view.findByText('33 of 33');
  fireEvent.press(view.getByTestId('category-card-uncensored'));
  expect(
    view.getByTestId('category-card-uncensored').props.accessibilityState
      .expanded,
  ).toBe(true);
  openSizes(view);
  expect(models(view)).toHaveLength(30);
  expect(view.queryByText('Qwen2.5 1.5B Instruct')).toBeNull();
  expect(
    view.getByTestId('category-card-censored').props.accessibilityState
      .expanded,
  ).toBe(false);
});

it('closes a category on a second tap', async () => {
  const view = render(<SimpleModels />, options);
  await view.findByText('33 of 33');
  fireEvent.press(view.getByTestId('category-card-uncensored'));
  openSizes(view);
  expect(models(view)).toHaveLength(30);
  fireEvent.press(view.getByTestId('category-card-uncensored'));
  expect(
    view.getByTestId('category-card-uncensored').props.accessibilityState
      .expanded,
  ).toBe(false);
  expect(models(view)).toHaveLength(0);
});

it('remembers an open category after leaving the screen until the next app start', async () => {
  const first = render(<SimpleModels />, options);
  await first.findByText('33 of 33');
  fireEvent.press(first.getByTestId('category-card-uncensored'));
  openSizes(first);
  expect(models(first)).toHaveLength(30);
  first.unmount();
  const second = render(<SimpleModels />, options);
  await second.findByText('33 of 33');
  expect(
    second.getByTestId('category-card-uncensored').props.accessibilityState
      .expanded,
  ).toBe(true);
  expect(models(second)).toHaveLength(30);
  expect(
    second.getByTestId('category-card-censored').props.accessibilityState
      .expanded,
  ).toBe(false);
  second.unmount();
  resetOpenCategories();
  const restarted = render(<SimpleModels />, options);
  await restarted.findByText('33 of 33');
  expect(models(restarted)).toHaveLength(0);
});

it('opens only categories that match a search and closes them when the search is cleared', async () => {
  const view = render(<SimpleModels />, options);
  await view.findByText('33 of 33');
  const search = view.getByLabelText('Search Hugging Face');
  fireEvent.changeText(search, 'Luciole');
  expect(view.getByText('Luciole 1B')).toBeTruthy();
  expect(
    view.getByTestId('category-card-uncensored').props.accessibilityState
      .expanded,
  ).toBe(true);
  expect(
    view.getByTestId('category-card-censored').props.accessibilityState
      .expanded,
  ).toBe(false);
  expect(view.queryByText('Qwen2.5 1.5B Instruct')).toBeNull();
  expect(models(view)).toHaveLength(1);
  fireEvent.changeText(search, '');
  expect(
    view.getByTestId('category-card-uncensored').props.accessibilityState
      .expanded,
  ).toBe(false);
  expect(
    view.getByTestId('category-card-censored').props.accessibilityState
      .expanded,
  ).toBe(false);
  expect(models(view)).toHaveLength(0);
  expect(view.queryByText('Luciole 1B')).toBeNull();
});
