import React from 'react';
import {Platform} from 'react-native';
import NativeHardwareInfo from '../../../specs/NativeHardwareInfo';
import {render, fireEvent, waitFor} from '../../../../jest/test-utils';

import {RecommendedModelsCard} from '../RecommendedModelsCard';
import {RECOMMENDED_12GB_MODELS} from '../../../utils/recommendedModels';
import {modelStore} from '../../../store';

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
});
