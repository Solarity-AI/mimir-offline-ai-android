import React from 'react';
import {Alert} from 'react-native';

import {fireEvent, render, waitFor} from '../../../../../jest/test-utils';

import {ModelFolderCard} from '../ModelFolderCard';
import {modelStore} from '../../../../store';

describe('ModelFolderCard', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    modelStore.modelFolder = {
      folderGranted: false,
      busy: false,
      totalBytes: 2 * 1024 * 1024 * 1024,
      modelCount: 2,
      flagged: [],
      relativePath: 'Download/Mimir/models',
    };
  });

  it('shows summary, location, migration info and flagged files when expanded', () => {
    modelStore.modelFolder.lastMigration = {moved: 1, waiting: 1};
    modelStore.modelFolder.flagged = [
      {
        path: '/downloads/Mimir/models/bad.gguf',
        name: 'bad.gguf',
        status: 'hash-mismatch',
      },
    ];

    const {getByTestId, getByText} = render(<ModelFolderCard />);
    expect(getByTestId('model-folder-card')).toBeTruthy();

    fireEvent.press(getByTestId('model-folder-accordion'));

    expect(getByText(/Download\/Mimir\/models/)).toBeTruthy();
    expect(getByTestId('model-folder-moved')).toBeTruthy();
    expect(getByTestId('model-folder-waiting')).toBeTruthy();
    expect(getByTestId('model-folder-flagged')).toBeTruthy();
    expect(getByText(/bad\.gguf/)).toBeTruthy();
  });

  it('calls openModelFolder and alerts on failure', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    (modelStore.openModelFolder as jest.Mock).mockResolvedValueOnce(false);

    const {getByTestId} = render(<ModelFolderCard />);
    fireEvent.press(getByTestId('model-folder-accordion'));
    fireEvent.press(getByTestId('model-folder-show'));

    await waitFor(() => {
      expect(modelStore.openModelFolder).toHaveBeenCalledTimes(1);
      expect(alertSpy).toHaveBeenCalled();
    });
    alertSpy.mockRestore();
  });

  it('rescans directly when folder access is already granted', () => {
    modelStore.modelFolder.folderGranted = true;

    const {getByTestId} = render(<ModelFolderCard />);
    fireEvent.press(getByTestId('model-folder-accordion'));
    fireEvent.press(getByTestId('model-folder-rescan'));

    expect(modelStore.rescanModelFolder).toHaveBeenCalledWith({
      fullCheck: true,
      importForeign: true,
    });
  });

  it('asks for folder access before rescanning when not yet granted', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    (modelStore.grantModelFolder as jest.Mock).mockResolvedValueOnce(true);

    const {getByTestId} = render(<ModelFolderCard />);
    fireEvent.press(getByTestId('model-folder-accordion'));
    fireEvent.press(getByTestId('model-folder-rescan'));

    expect(alertSpy).toHaveBeenCalledTimes(1);
    const buttons = alertSpy.mock.calls[0][2] as Array<{
      onPress?: () => Promise<void> | void;
    }>;
    await buttons[1].onPress?.();

    expect(modelStore.grantModelFolder).toHaveBeenCalledTimes(1);
    expect(modelStore.rescanModelFolder).toHaveBeenCalledWith({
      fullCheck: true,
      importForeign: true,
    });
    alertSpy.mockRestore();
  });
});
