import React from 'react';
import {AppState, Platform} from 'react-native';
import NativeHardwareInfo from '../../../specs/NativeHardwareInfo';
import {act, render, fireEvent, waitFor} from '../../../../jest/test-utils';

import {RecommendedModelsCard} from '../RecommendedModelsCard';
import {RECOMMENDED_12GB_MODELS} from '../../../utils/recommendedModels';
import {modelStore} from '../../../store';

type MemoryReading = {
  totalBytes: number;
  availableBytes: number;
  memAvailableBytes: number;
  lowMemory: boolean;
};

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(res => {
    resolve = res;
  });
  return {promise, resolve};
};

describe('RecommendedModelsCard ("Runs well on this phone")', () => {
  const previousOS = Platform.OS;
  afterEach(() => {
    Object.defineProperty(Platform, 'OS', {
      value: previousOS,
      configurable: true,
    });
  });
  beforeEach(() => {
    Object.defineProperty(Platform, 'OS', {
      value: 'android',
      configurable: true,
    });
    jest.clearAllMocks();
    modelStore.models = [];
  });

  it('shows 3 curated uncensored defaults with sizes and RAM needs on 12 GB devices', async () => {
    const {getByTestId, getByText} = render(
      <RecommendedModelsCard deviceMemoryBytes={11_650_000_000} />,
    );

    await waitFor(() =>
      expect(getByTestId('recommended-12gb-models-card')).toBeDefined(),
    );
    expect(getByText('Runs well on this phone')).toBeDefined();
    expect(RECOMMENDED_12GB_MODELS).toHaveLength(3);

    for (const entry of RECOMMENDED_12GB_MODELS) {
      expect(
        getByTestId(`recommended-model-row-${entry.hfFilename}`),
      ).toBeDefined();
      expect(
        getByText(`${entry.tierLabel} · ${entry.displayName}`),
      ).toBeDefined();
      expect(getByText(entry.summary)).toBeDefined();
    }

    fireEvent.press(
      getByTestId(
        `recommended-download-${RECOMMENDED_12GB_MODELS[0].hfFilename}`,
      ),
    );
    expect(modelStore.downloadHFModel).toHaveBeenCalledTimes(1);
  });

  it('hides recommendations that exceed current available memory', async () => {
    (NativeHardwareInfo.getMemoryInfo as jest.Mock).mockResolvedValueOnce({
      totalBytes: 11_650_000_000,
      availableBytes: 2e9,
      memAvailableBytes: 2e9,
      lowMemory: false,
    });
    const {findByText, queryByText} = render(
      <RecommendedModelsCard deviceMemoryBytes={11_650_000_000} />,
    );
    await findByText(RECOMMENDED_12GB_MODELS[0].summary);
    expect(queryByText(RECOMMENDED_12GB_MODELS[2].summary)).toBeNull();
  });

  it('renders nothing on devices below 10 GB RAM', () => {
    const {queryByTestId} = render(
      <RecommendedModelsCard deviceMemoryBytes={6_000_000_000} />,
    );
    expect(queryByTestId('recommended-12gb-models-card')).toBeNull();
  });

  it('hides stale recommendations while checking memory after returning to the app and ignores late low readings', async () => {
    const listeners: Array<(state: string) => void> = [];
    const addListener = AppState.addEventListener as jest.Mock;
    const prevAddListener = addListener.getMockImplementation();
    addListener.mockImplementation((_type, handler) => {
      listeners.push(handler as (state: string) => void);
      return {remove: jest.fn()};
    });
    const highMemory: MemoryReading = {
      totalBytes: 11_650_000_000,
      availableBytes: 8e9,
      memAvailableBytes: 8e9,
      lowMemory: false,
    };
    const lowMemory: MemoryReading = {
      totalBytes: 11_650_000_000,
      availableBytes: 2e9,
      memAvailableBytes: 2e9,
      lowMemory: true,
    };
    const getMemoryInfo = NativeHardwareInfo.getMemoryInfo as jest.Mock;
    const prevGetMemoryInfo = getMemoryInfo.getMockImplementation();
    const secondRead = deferred<MemoryReading>();
    const thirdRead = deferred<MemoryReading>();
    getMemoryInfo
      .mockResolvedValueOnce(highMemory)
      .mockReturnValueOnce(secondRead.promise)
      .mockReturnValueOnce(thirdRead.promise);

    try {
      const largeDownloadId = `recommended-download-${RECOMMENDED_12GB_MODELS[2].hfFilename}`;
      const {findByTestId, queryByTestId} = render(
        <RecommendedModelsCard deviceMemoryBytes={11_650_000_000} />,
      );

      await findByTestId(largeDownloadId);

      // Foreground resume starts a fresh reading; stale large download must clear while pending.
      act(() => {
        listeners.forEach(fn => fn('active'));
      });
      expect(queryByTestId(largeDownloadId)).toBeNull();

      // Another foreground resume supersedes the delayed low reading.
      act(() => {
        listeners.forEach(fn => fn('active'));
      });
      expect(queryByTestId(largeDownloadId)).toBeNull();

      // Latest check resolves with enough memory -> recommendations return.
      await act(async () => {
        thirdRead.resolve(highMemory);
        await thirdRead.promise;
      });
      await findByTestId(largeDownloadId);

      // Late low reading settles afterward -> must not override the newer result.
      await act(async () => {
        secondRead.resolve(lowMemory);
        await secondRead.promise;
      });
      expect(queryByTestId(largeDownloadId)).not.toBeNull();
    } finally {
      if (prevAddListener) {
        addListener.mockImplementation(prevAddListener);
      }
      getMemoryInfo.mockReset();
      if (prevGetMemoryInfo) {
        getMemoryInfo.mockImplementation(prevGetMemoryInfo);
      }
    }
  });

  it('hides stale recommendations while re-checking after total memory drops', async () => {
    const highMemory: MemoryReading = {
      totalBytes: 11_650_000_000,
      availableBytes: 8e9,
      memAvailableBytes: 8e9,
      lowMemory: false,
    };
    const nextRead = deferred<MemoryReading>();
    const getMemoryInfo = NativeHardwareInfo.getMemoryInfo as jest.Mock;
    const prevGetMemoryInfo = getMemoryInfo.getMockImplementation();
    getMemoryInfo
      .mockResolvedValueOnce(highMemory)
      .mockReturnValueOnce(nextRead.promise);

    try {
      const largeDownloadId = `recommended-download-${RECOMMENDED_12GB_MODELS[2].hfFilename}`;
      const {findByTestId, queryByTestId, rerender} = render(
        <RecommendedModelsCard deviceMemoryBytes={11_650_000_000} />,
      );
      await findByTestId(largeDownloadId);

      rerender(<RecommendedModelsCard deviceMemoryBytes={6_000_000_000} />);
      expect(queryByTestId(largeDownloadId)).toBeNull();

      await act(async () => {
        nextRead.resolve({
          totalBytes: 6_000_000_000,
          availableBytes: 4e9,
          memAvailableBytes: 4e9,
          lowMemory: false,
        });
        await nextRead.promise;
      });
      expect(queryByTestId(largeDownloadId)).toBeNull();
    } finally {
      getMemoryInfo.mockReset();
      if (prevGetMemoryInfo) {
        getMemoryInfo.mockImplementation(prevGetMemoryInfo);
      }
    }
  });
});
