import React from 'react';
import {Snackbar} from 'react-native-paper';

import {render, fireEvent, act} from '../../../../../jest/test-utils';

import {ModelNotLoadedMessage} from '../ModelNotLoadedMessage';

import {modelStore} from '../../../../store';

import {l10n} from '../../../../locales';
import {basicModel, modelsList} from '../../../../../jest/fixtures/models';

const mockNavigate = jest.fn();

jest.mock('@react-navigation/native', () => {
  const actualNav = jest.requireActual('@react-navigation/native');
  return {
    ...actualNav,
    useNavigation: () => ({
      addListener: jest.fn((_evt: string, _cb: any) => ({remove: jest.fn()})),
      navigate: mockNavigate,
      goBack: jest.fn(),
      setOptions: jest.fn(),
      dispatch: jest.fn(),
    }),
    useRoute: () => ({key: 'test', name: 'Test'}),
  };
});

const customRender = (ui: React.ReactElement, options: any = {}) =>
  render(ui, {
    withBottomSheetProvider: true,
    withNavigation: true,
    withSafeArea: true,
    ...options,
  });

describe('ModelNotLoadedMessage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    modelStore.models = modelsList;
    modelStore.lastUsedModelId = undefined;
    (modelStore.selectModel as jest.Mock).mockReset();
  });

  it('renders correctly when no last used model exists', () => {
    const {getByText} = customRender(<ModelNotLoadedMessage />);
    expect(getByText(l10n.en.chat.pleaseLoadModel)).toBeTruthy();
  });

  it('renders correctly when last used model exists', () => {
    modelStore.lastUsedModelId = modelStore.models[0].id;
    const {getByText} = customRender(<ModelNotLoadedMessage />);

    expect(getByText(l10n.en.chat.readyToChat)).toBeTruthy();
    expect(getByText(l10n.en.chat.load)).toBeTruthy();
  });

  it.each([false, true])(
    'can be dismissed without taking an action (previous model: %s)',
    previous => {
      if (previous) modelStore.lastUsedModelId = basicModel.id;
      const label = previous
        ? l10n.en.chat.readyToChat
        : l10n.en.chat.pleaseLoadModel;
      const view = customRender(<ModelNotLoadedMessage />);
      expect(view.getByText(label)).toBeTruthy();
      fireEvent.press(view.getByLabelText(l10n.en.common.dismiss));
      expect(view.queryByText(label)).toBeNull();
      expect(mockNavigate).not.toHaveBeenCalled();
      expect(modelStore.selectModel).not.toHaveBeenCalled();
      view.unmount();
      expect(
        customRender(<ModelNotLoadedMessage />).getByText(label),
      ).toBeTruthy();
    },
  );

  it('hides automatically without choosing a model', () => {
    jest.useFakeTimers();
    try {
      const view = customRender(<ModelNotLoadedMessage />);
      expect(view.getByText(l10n.en.chat.pleaseLoadModel)).toBeTruthy();
      act(() => {
        jest.advanceTimersByTime(Snackbar.DURATION_MEDIUM + 500);
      });
      expect(view.queryByText(l10n.en.chat.pleaseLoadModel)).toBeNull();
      expect(modelStore.selectModel).not.toHaveBeenCalled();
      expect(mockNavigate).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('navigates to Models page when no last model exists', () => {
    const {getByText, queryByText} = customRender(<ModelNotLoadedMessage />);

    fireEvent.press(getByText(l10n.en.chat.goToModels));

    expect(mockNavigate).toHaveBeenCalledWith('Models');
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(queryByText(l10n.en.chat.pleaseLoadModel)).toBeNull();
  });

  it('loads last used model when available', async () => {
    modelStore.lastUsedModelId = basicModel.id;
    (modelStore.selectModel as jest.Mock).mockResolvedValue(undefined);

    const {getByText, queryByText} = customRender(<ModelNotLoadedMessage />);

    act(() => {
      fireEvent.press(getByText(l10n.en.chat.load));
    });

    expect(modelStore.selectModel).toHaveBeenCalledWith(basicModel);
    expect(modelStore.selectModel).toHaveBeenCalledTimes(1);
    expect(queryByText(l10n.en.chat.readyToChat)).toBeNull();
  });

  it('offers the model again after a failed load', async () => {
    modelStore.lastUsedModelId = basicModel.id;
    (modelStore.selectModel as jest.Mock)
      .mockRejectedValueOnce(new Error('Failed to load model'))
      .mockResolvedValueOnce(undefined);

    const failed = customRender(<ModelNotLoadedMessage />);
    fireEvent.press(failed.getByText(l10n.en.chat.load));
    // Jest fails the test here if the message leaves the rejection unhandled.
    await act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));
    expect(mockNavigate).not.toHaveBeenCalled();
    failed.unmount();

    const {getByText} = customRender(<ModelNotLoadedMessage />);
    expect(getByText(l10n.en.chat.readyToChat)).toBeTruthy();
    fireEvent.press(getByText(l10n.en.chat.load));
    await act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));

    expect((modelStore.selectModel as jest.Mock).mock.calls).toEqual([
      [basicModel],
      [basicModel],
    ]);
  });

  it('updates last used model state on mount', async () => {
    modelStore.lastUsedModelId = basicModel.id;

    const {getByText} = customRender(<ModelNotLoadedMessage />);

    // Wait for the useEffect to run
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(getByText(l10n.en.chat.readyToChat)).toBeTruthy();
  });
});
