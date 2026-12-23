import React from 'react';
import {Dimensions, Platform, StyleSheet} from 'react-native';
import {runInAction} from 'mobx';
import {act, fireEvent, render} from '../../../../jest/test-utils';
import {modelStore} from '../../../store';
import NativeHardwareInfo from '../../../specs/NativeHardwareInfo';
import * as memoryService from '../../../services/memory';
import {SimpleModels, StartModel} from '../Models';
import {resetOpenCategories} from '../ModelLibrary';

const options = {
  withSafeArea: true,
  withNavigation: true,
  withBottomSheetProvider: true,
};
const previousOS = Platform.OS;
const previousVersion = Platform.Version;
const previousWindow = Dimensions.get('window');
const previousScreen = Dimensions.get('screen');

const setWindow = (width: number, height: number) => {
  const size = {width, height, scale: 1, fontScale: 1};
  act(() => Dimensions.set({window: size, screen: size}));
};

const styleOf = (node: {props: {style?: any}}) =>
  StyleSheet.flatten(node.props.style) ?? {};

type Node = ReturnType<ReturnType<typeof render>['getByTestId']>;

/** Largest width the views around a node allow it. */
const widthLimit = (node: Node) => {
  let limit = Infinity;
  for (let at: Node | null = node.parent; at; at = at.parent) {
    for (const style of [at.props.style, at.props.contentContainerStyle]) {
      const max = StyleSheet.flatten(style)?.maxWidth;
      if (typeof max === 'number') limit = Math.min(limit, max);
    }
  }
  return limit;
};

const rowAround = (node: Node) => {
  for (let at: Node | null = node.parent; at; at = at.parent) {
    if (styleOf(at).flexDirection === 'row') return styleOf(at);
  }
  return undefined;
};

beforeEach(() => {
  resetOpenCategories();
  jest.clearAllMocks();
  (NativeHardwareInfo.getMemoryInfo as jest.Mock).mockResolvedValue({
    totalBytes: 11_650_000_000,
    availableBytes: 9e9,
    memAvailableBytes: 9e9,
    lowMemThresholdBytes: 256e6,
    lowMemory: false,
    processRssBytes: 100e6,
  });
  jest.spyOn(memoryService, 'readTotalMemory').mockResolvedValue({
    state: 'read',
    bytes: 11_650_000_000,
  } as Awaited<ReturnType<typeof memoryService.readTotalMemory>>);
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
  act(() => Dimensions.set({window: previousWindow, screen: previousScreen}));
  Object.defineProperty(Platform, 'OS', {
    value: previousOS,
    configurable: true,
  });
  Object.defineProperty(Platform, 'Version', {
    value: previousVersion,
    configurable: true,
  });
});

describe('Models', () => {
  it.each([
    [1536, 960],
    [2560, 1440],
  ])(
    'puts the 2 categories side by side at %i × %i, each at its own height',
    async (width, height) => {
      setWindow(width, height);
      const view = render(<SimpleModels />, options);
      await view.findByText('33 of 33');
      const cards = view.getByTestId('category-cards');
      expect(widthLimit(cards)).toBe(1120);
      const search = view.getByLabelText('Search Hugging Face');
      expect(widthLimit(search)).toBe(1120);
      expect(styleOf(cards)).toMatchObject({
        flexDirection: 'row',
        alignItems: 'flex-start',
      });
      for (const category of ['uncensored', 'censored']) {
        fireEvent.press(view.getByTestId('category-card-' + category));
      }
      expect(view.getAllByTestId(/^size-card-/)).toHaveLength(6);
    },
  );

  it.each([
    [360, 780],
    [1199, 960],
  ])('keeps 1 column of categories at %i × %i', async (width, height) => {
    setWindow(width, height);
    const view = render(<SimpleModels />, options);
    await view.findByText('33 of 33');
    const cards = view.getByTestId('category-cards');
    expect(widthLimit(cards)).toBe(760);
    expect(styleOf(cards)).toEqual({gap: 18});
  });
});

describe('Welcome', () => {
  const intro = 'Download a model to chat offline.';

  it.each([
    [1536, 960],
    [2560, 1440],
  ])('gives the model choices more room at %i × %i', async (width, height) => {
    setWindow(width, height);
    const view = render(<StartModel />, options);
    const small = await view.findByTestId('recommended-option-small');
    expect(widthLimit(view.getByText(intro))).toBe(1040);
    expect(rowAround(small)).toMatchObject({alignItems: 'flex-start'});
    expect(widthLimit(view.getByTestId('download-and-start'))).toBe(460);
  });

  it('keeps the phone layout at 360 × 780', async () => {
    setWindow(360, 780);
    const view = render(<StartModel />, options);
    const small = await view.findByTestId('recommended-option-small');
    expect(widthLimit(view.getByText(intro))).toBe(460);
    expect(rowAround(small)).toBeUndefined();
  });

  it('keeps the tablet layout below 1200', async () => {
    setWindow(1199, 960);
    const view = render(<StartModel />, options);
    const small = await view.findByTestId('recommended-option-small');
    expect(widthLimit(view.getByText(intro))).toBe(760);
    expect(rowAround(small)?.alignItems).toBeUndefined();
  });
});
