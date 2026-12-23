import React from 'react';
import {Dimensions, Platform, ScrollView, StyleSheet} from 'react-native';
import {runInAction} from 'mobx';
import {act, fireEvent, render, within} from '../../../../jest/test-utils';
import {hfStore, modelStore} from '../../../store';
import NativeHardwareInfo from '../../../specs/NativeHardwareInfo';
import * as memoryService from '../../../services/memory';
import {SimpleModels, StartModel} from '../Models';
import {resetOpenCategories} from '../ModelLibrary';
import {recommendedModels} from '../library';

const options = {
  withSafeArea: true,
  withNavigation: true,
  withBottomSheetProvider: true,
};
const previousOS = Platform.OS;
const previousWindow = Dimensions.get('window');
const previousScreen = Dimensions.get('screen');
const [small] = recommendedModels;

const setWindow = (width: number, height: number) => {
  const size = {width, height, scale: 1, fontScale: 1};
  act(() => Dimensions.set({window: size, screen: size}));
};
const styleOf = (node: {props: {style?: any}}) =>
  StyleSheet.flatten(node.props.style) ?? {};

beforeEach(() => {
  resetOpenCategories();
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
  jest.restoreAllMocks();
});

describe('first download', () => {
  it.each([
    [1536, 960],
    [2560, 1440],
  ])(
    'keeps the choices, notice and button in 1 panel at %i × %i',
    async (width, height) => {
      setWindow(width, height);
      const view = render(<StartModel />, options);
      const panel = within(await view.findByTestId('recommended-picker'));
      expect(styleOf(view.getByTestId('recommended-picker')).borderWidth).toBe(
        1,
      );
      expect(panel.getAllByTestId(/^recommended-option-/)).toHaveLength(3);
      expect(panel.getByText(/GB free/)).toBeTruthy();
      expect(styleOf(panel.getByTestId('download-actions')).flexDirection).toBe(
        'row',
      );
      expect(panel.getByTestId('download-and-start')).toBeTruthy();
    },
  );

  it('marks the suggestion as unverified and stacks the button on a phone', async () => {
    setWindow(360, 780);
    const view = render(<StartModel />, options);
    const badge = await view.findByTestId('unverified-badge');
    expect(within(badge).getByText('Not verified with Mimir')).toBeTruthy();
    expect(styleOf(badge).borderWidth).toBe(1);
    expect(
      styleOf(view.getByTestId('recommended-picker')).borderWidth,
    ).toBeUndefined();
    expect(
      styleOf(view.getByTestId('download-actions')).flexDirection,
    ).toBeUndefined();
  });
});

describe('files of a selected repository', () => {
  const repo = {
    ...small.hfModel,
    id: 'models/generic-card',
    tags: [],
    siblings: ['Same-Q4_K_M.gguf', 'Same-Q4_K_S.gguf', 'Same.gguf'].map(
      (rfilename, i) => ({
        ...small.modelFile,
        rfilename,
        displayName: 'Same model',
        size: 1e9 + i * 1e6,
        lfs: undefined,
      }),
    ),
  };

  it('names the repository, counts its files and tells the variants apart', async () => {
    const initial = hfStore.models;
    const clear = hfStore.clearError;
    try {
      hfStore.models = [repo];
      hfStore.clearError = jest.fn();
      jest.spyOn(global, 'fetch').mockResolvedValue({
        ok: false,
        status: 404,
        headers: {get: () => null},
      } as unknown as Response);
      const view = render(<SimpleModels />, options);
      const bar = () =>
        view.UNSAFE_getByType(ScrollView).props.persistentScrollbar;
      expect(bar()).toBe(false);
      const field = view.getByLabelText('Search Hugging Face');
      fireEvent.changeText(field, 'same');
      fireEvent(field, 'submitEditing');
      fireEvent.press(await view.findByText(repo.id));

      const header = within(await view.findByTestId('selected-repo'));
      expect(header.getByRole('header', {name: repo.id})).toBeTruthy();
      expect(header.getByText('3 model files')).toBeTruthy();
      expect(bar()).toBe(true);
      const variants = view.getAllByTestId(/^variant-/);
      expect(variants.map(v => v.props.children)).toEqual(
        expect.arrayContaining(['Q4_K_M', 'Q4_K_S']),
      );
      expect(variants).toHaveLength(2);
      expect(view.getByLabelText(/^Same model, Q4_K_S, 1\.0 GB/)).toBeTruthy();

      fireEvent.press(header.getByText('Back to results'));
      expect(view.queryByTestId('selected-repo')).toBeNull();
      expect(bar()).toBe(false);
    } finally {
      hfStore.models = initial;
      hfStore.clearError = clear;
    }
  });
});
