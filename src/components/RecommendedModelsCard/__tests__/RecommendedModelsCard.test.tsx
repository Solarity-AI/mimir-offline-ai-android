import React from 'react';
import {render, fireEvent} from '../../../../jest/test-utils';

import {RecommendedModelsCard} from '../RecommendedModelsCard';
import {RECOMMENDED_12GB_MODELS} from '../../../utils/recommendedModels';
import {modelStore} from '../../../store';

describe('RecommendedModelsCard ("Runs well on this phone")', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    modelStore.models = [];
  });

  it('shows 3 curated uncensored defaults with sizes and RAM needs on 12 GB devices', () => {
    const {getByTestId, getByText} = render(
      <RecommendedModelsCard deviceMemoryBytes={11_650_000_000} />,
    );

    expect(getByTestId('recommended-12gb-models-card')).toBeDefined();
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

  it('renders nothing on devices below 10 GB RAM', () => {
    const {queryByTestId} = render(
      <RecommendedModelsCard deviceMemoryBytes={6_000_000_000} />,
    );
    expect(queryByTestId('recommended-12gb-models-card')).toBeNull();
  });
});
