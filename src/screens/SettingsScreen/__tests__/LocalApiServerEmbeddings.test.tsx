import React from 'react';
import {Alert} from 'react-native';

import {runInAction} from 'mobx';
import DeviceInfo from 'react-native-device-info';

import {act, fireEvent, render} from '../../../../jest/test-utils';
import {mockDocumentStore as store} from '../../../../__mocks__/stores/documentStore';
import {LocalApiServerCard} from '../LocalApiServerCard';

const setState = (state: Partial<typeof store>) =>
  runInAction(() => Object.assign(store, state));

const open = async () => {
  const view = render(<LocalApiServerCard />);
  await act(async () => {});
  return view;
};

const ID = 'local-api-server-embeddings';

describe('Search model in the API server settings (#728)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(DeviceInfo.getFreeDiskStorage).mockResolvedValue(50e9);
    setState({
      searchModelState: 'missing',
      downloadError: null,
      downloadProgress: 0,
    });
  });

  afterAll(() => setState({searchModelState: 'ready'}));

  it('looks for the model and downloads it only when asked', async () => {
    const {getByTestId} = await open();
    expect(store.open).toHaveBeenCalledTimes(1);
    expect(store.downloadSearchModel).not.toHaveBeenCalled();
    fireEvent.press(getByTestId(`${ID}-download`));
    expect(store.downloadSearchModel).toHaveBeenCalledTimes(1);
  });

  it('offers no download without enough storage', async () => {
    jest.mocked(DeviceInfo.getFreeDiskStorage).mockResolvedValue(1e6);
    const {getByTestId} = await open();
    expect(getByTestId(`${ID}-download`)).toBeDisabled();
  });

  it('says that a download failed', async () => {
    setState({downloadError: new Error('offline')});
    const {getByText} = await open();
    expect(getByText(/The download stopped/)).toBeTruthy();
  });

  it('shows the progress and can cancel', async () => {
    setState({searchModelState: 'downloading', downloadProgress: 41.6});
    const {getByTestId, getByText} = await open();
    expect(getByText('Downloading search model · 42%')).toBeTruthy();
    fireEvent.press(getByTestId(`${ID}-cancel`));
    expect(store.cancelDownload).toHaveBeenCalledTimes(1);
  });

  it('deletes the model only after a confirmation', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    setState({searchModelState: 'ready'});
    const {getByTestId, queryByTestId} = await open();
    expect(queryByTestId(`${ID}-download`)).toBeNull();
    fireEvent.press(getByTestId(`${ID}-delete`));
    expect(store.deleteSearchModel).not.toHaveBeenCalled();
    alert.mock.calls[0][2]?.[1].onPress?.();
    expect(store.deleteSearchModel).toHaveBeenCalledTimes(1);
  });
});
