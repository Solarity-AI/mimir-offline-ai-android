import React from 'react';
import {Alert, StyleSheet} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';

import {
  render as baseRender,
  fireEvent,
  waitFor,
  act,
} from '../../../../../../../jest/test-utils';
import {
  hfModel1,
  createModel,
  mockHFModel1,
  modelsList,
} from '../../../../../../../jest/fixtures/models';

import {ModelFileCard} from '../ModelFileCard';

import {downloadManager} from '../../../../../../services/downloads';

import {modelStore} from '../../../../../../store';
import {useMemoryCheck} from '../../../../../../hooks/useMemoryCheck';

const render = (ui: React.ReactElement, options: any = {}) =>
  baseRender(ui, {withBottomSheetProvider: true, ...options});

describe('ModelFileCard', () => {
  const mockModelFile = {
    rfilename: 'test-model.gguf',
    size: 1000 * 1000 * 500, // 1GB
    oid: 'test-oid',
    canFitInStorage: true,
  };
  let downloadedHFModel;

  beforeEach(() => {
    downloadedHFModel = createModel({
      ...hfModel1,
      isDownloaded: true,
    });
    modelStore.models = modelsList;
    jest.clearAllMocks();
    jest.spyOn(Alert, 'alert');

    (downloadManager.isDownloading as jest.Mock).mockReset();
  });

  it('renders correctly with initial props', () => {
    const {getByTestId, getByText} = render(
      <ModelFileCard modelFile={mockModelFile} hfModel={mockHFModel1} />,
    );

    // Check that the card and file name are rendered using testIDs
    expect(getByTestId('model-file-card-test-model.gguf')).toBeDefined();
    expect(getByTestId('model-file-name-test-model.gguf')).toBeDefined();
    expect(getByText('500 MB')).toBeDefined();
    expect(getByText(/Not verified with Mimir/)).toBeTruthy();
  });

  it('handles bookmark toggle when not bookmarked', async () => {
    const {getByTestId} = render(
      <ModelFileCard modelFile={mockModelFile} hfModel={mockHFModel1} />,
    );

    await act(async () => {
      fireEvent.press(getByTestId('bookmark-button'));
    });

    expect(modelStore.addHFModel).toHaveBeenCalledWith(
      mockHFModel1,
      mockModelFile,
    );
  });

  it('shows alert when trying to remove downloaded model', async () => {
    modelStore.models = [downloadedHFModel];

    const {getByTestId} = render(
      <ModelFileCard
        modelFile={downloadedHFModel.hfModelFile!}
        hfModel={downloadedHFModel.hfModel!}
      />,
    );

    await act(async () => {
      fireEvent.press(getByTestId('bookmark-button'));
    });

    expect(Alert.alert).toHaveBeenCalledWith(
      'Cannot Remove',
      'The model is downloaded. Please delete the file first.',
    );
  });

  it('handles download initiation', async () => {
    const {getByTestId} = render(
      <ModelFileCard
        modelFile={mockHFModel1.siblings[0]}
        deviceMemoryBytes={12e9}
        hfModel={mockHFModel1}
      />,
    );

    await waitFor(() =>
      expect(
        getByTestId('download-button').props.accessibilityState.disabled,
      ).toBe(false),
    );
    await act(async () => {
      fireEvent.press(getByTestId('download-button'));
    });

    expect(modelStore.downloadHFModel).toHaveBeenCalledWith(
      mockHFModel1,
      mockHFModel1.siblings[0],
      {enableVision: true},
    );
  });

  it('handles download cancellation', async () => {
    modelStore.models = [hfModel1];

    (downloadManager.isDownloading as jest.Mock).mockImplementation(modelId => {
      return modelId === hfModel1.id;
    });
    const {getByTestId} = render(
      <ModelFileCard
        modelFile={hfModel1.hfModelFile!}
        hfModel={hfModel1.hfModel!}
      />,
    );

    await act(async () => {
      fireEvent.press(getByTestId('cancel-button'));
    });

    expect(modelStore.cancelDownload).toHaveBeenCalledWith(hfModel1.id);
  });

  describe('progress fill', () => {
    const fillWidth = (ui: ReturnType<typeof render>) =>
      StyleSheet.flatten(ui.UNSAFE_getByType(LinearGradient).props.style).width;
    const renderWithProgress = (downloading: boolean) => {
      modelStore.models = [{...hfModel1, isDownloaded: false, progress: 40}];
      (downloadManager.isDownloading as jest.Mock).mockReturnValue(downloading);
      return render(
        <ModelFileCard
          modelFile={hfModel1.hfModelFile!}
          hfModel={hfModel1.hfModel!}
        />,
      );
    };

    it('follows progress while downloading', () => {
      expect(fillWidth(renderWithProgress(true))).toBe('40%');
    });

    it('stays empty for progress left from a failed download', () => {
      expect(fillWidth(renderWithProgress(false))).toBe('0%');
    });
  });

  it('disables download button when storage is insufficient', () => {
    const insufficientStorageFile = {
      ...mockModelFile,
      canFitInStorage: false,
    };

    const {getByTestId} = render(
      <ModelFileCard
        modelFile={insufficientStorageFile}
        hfModel={mockHFModel1}
      />,
    );

    expect(
      getByTestId('download-button').props.accessibilityState.disabled,
    ).toBe(true);
  });

  it('shows delete confirmation for downloaded model', async () => {
    modelStore.models = [downloadedHFModel];

    const {getByTestId} = render(
      <ModelFileCard
        modelFile={downloadedHFModel.hfModelFile!}
        hfModel={downloadedHFModel.hfModel!}
      />,
    );

    await act(async () => {
      fireEvent.press(getByTestId('download-button'));
    });

    expect(Alert.alert).toHaveBeenCalledWith(
      'Delete Model',
      'Are you sure you want to delete this downloaded model?',
      expect.any(Array),
    );
  });

  it('checks memory with an estimate while a split part size is unknown (#295)', () => {
    const GB = 1024 ** 3;
    const splitFile = {
      rfilename: 'Model-Q4_K_M-00001-of-00003.gguf',
      oid: 'split-unknown-oid',
      canFitInStorage: true,
      splitParts: [
        {rfilename: 'Model-Q4_K_M-00001-of-00003.gguf', size: 10 * GB},
        {rfilename: 'Model-Q4_K_M-00002-of-00003.gguf'},
        {rfilename: 'Model-Q4_K_M-00003-of-00003.gguf', size: 4 * GB},
      ],
    };

    render(<ModelFileCard modelFile={splitFile} hfModel={mockHFModel1} />);

    const calls = (useMemoryCheck as jest.Mock).mock.calls;
    const checked = calls[calls.length - 1][0];
    // Known parts alone are 14 GB; the missing part counts as 10 GB.
    expect(checked.size).toBe(24 * GB);
  });

  it('keeps a memory warning while only the last split part has a size (#295)', () => {
    const GB = 1024 ** 3;
    const splitFile = (firstPartSize?: number) => ({
      rfilename: 'Model-Q4_K_M-00001-of-00003.gguf',
      oid: 'split-last-only-oid',
      canFitInStorage: true,
      splitParts: [
        {rfilename: 'Model-Q4_K_M-00001-of-00003.gguf', size: firstPartSize},
        {rfilename: 'Model-Q4_K_M-00002-of-00003.gguf'},
        {rfilename: 'Model-Q4_K_M-00003-of-00003.gguf', size: 4 * GB},
      ],
    });

    // The memory check itself finds nothing: it only sees the known 4 GB.
    const {getByText, rerender} = render(
      <ModelFileCard modelFile={splitFile()} hfModel={mockHFModel1} />,
    );
    // Storage (the size is not complete) and memory.
    fireEvent.press(getByText('2 Warnings'));
    expect(getByText(/exceeds your device's total memory/)).toBeTruthy();

    // With a full part's size there is an estimate, and the check decides.
    rerender(
      <ModelFileCard modelFile={splitFile(10 * GB)} hfModel={mockHFModel1} />,
    );
    expect(getByText('Low Storage')).toBeTruthy();
  });

  it('blocks 1-tap download and displays Will not fit when a split model exceeds phone memory', async () => {
    const hugeSplitFile = {
      rfilename: 'UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf',
      displayName: 'UD-Q4_K_M/Qwen4-35B-A3B-UD-Q4_K_M.gguf',
      size: 35_184_000_000,
      splitCount: 2,
      isCompleteSplit: true,
      canFitInStorage: true,
      oid: 'split-oid',
    };

    const {getByTestId, getByText, getAllByText} = render(
      <ModelFileCard
        modelFile={hugeSplitFile}
        hfModel={mockHFModel1}
        deviceMemoryBytes={11_650_000_000}
      />,
    );

    expect(getByTestId('fit-verdict-will_not_fit')).toBeDefined();
    expect(getAllByText('Will not fit').length).toBeGreaterThanOrEqual(1);
    expect(getByText('2 parts')).toBeDefined();
    expect(
      getByTestId('download-button').props.accessibilityState.disabled,
    ).toBe(true);

    await act(async () => {
      fireEvent.press(getByTestId('download-button'));
    });
    expect(modelStore.downloadHFModel).not.toHaveBeenCalled();
  });
});
