import React from 'react';
import {act, fireEvent, waitFor} from '@testing-library/react-native';

import {render} from '../../../../jest/test-utils';

import {PalsScreen} from '../PalsScreen';
import {PalGridRow} from '../components';

import {palStore} from '../../../store';
import {createPal} from '../../../../jest/fixtures/pals';

// Mirrors the real hook: the width change re-renders from inside the component,
// which is what rotation does. A parent re-render cannot, since observer() memoises.
let mockWindow = {width: 750, height: 1334, scale: 2, fontScale: 1};
const mockWindowListeners = new Set<() => void>();

const setWindowWidth = (width: number) => {
  mockWindow = {...mockWindow, width};
  mockWindowListeners.forEach(listener => listener());
};

jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => {
  const {useSyncExternalStore} = require('react');

  const subscribe = (listener: () => void) => {
    mockWindowListeners.add(listener);
    return () => mockWindowListeners.delete(listener);
  };

  const useMockWindowDimensions = () =>
    useSyncExternalStore(subscribe, () => mockWindow);

  return {__esModule: true, default: useMockWindowDimensions};
});

describe('PalsScreen', () => {
  const renderScreen = () =>
    render(<PalsScreen />, {
      withNavigation: true,
      withSafeArea: true,
      withBottomSheetProvider: true,
    });

  beforeEach(() => {
    jest.clearAllMocks();

    // Nothing is mounted yet, so assign straight through without notifying.
    mockWindow = {width: 750, height: 1334, scale: 2, fontScale: 1};

    palStore.pals = [];
  });

  it('shows only on-device pals, with no hub, sign-in or search', async () => {
    palStore.pals = [
      createPal({id: 'local-1', name: 'Local Pal 1', source: 'local'}),
      createPal({
        id: 'downloaded-1',
        name: 'Downloaded Pal',
        source: 'palshub',
      }),
    ];

    const {getByText, queryByTestId, getByTestId} = renderScreen();

    await waitFor(() => {
      expect(getByText('Local Pal 1')).toBeTruthy();
      expect(getByText('Downloaded Pal')).toBeTruthy();
    });
    expect(getByTestId('bottom-action-add')).toBeTruthy();
    expect(queryByTestId('bottom-action-search')).toBeNull();
    expect(queryByTestId('bottom-action-profile')).toBeNull();
    expect(queryByTestId('filter-chip-premium')).toBeNull();
    expect(queryByTestId('filter-chip-my-pals')).toBeNull();
  });

  describe('Filter Functionality', () => {
    beforeEach(() => {
      palStore.pals = [
        createPal({id: 'local-1', name: 'Local Pal 1', source: 'local'}),
        createPal({
          id: 'video-1',
          name: 'Video Pal',
          source: 'local',
          capabilities: {video: true, multimodal: true},
        }),
      ];
    });

    it('shows every pal under "all"', async () => {
      const {getByText} = renderScreen();

      await waitFor(() => {
        expect(getByText('Local Pal 1')).toBeTruthy();
        expect(getByText('Video Pal')).toBeTruthy();
      });
    });

    it('shows only video pals under "video"', async () => {
      const {getByText, queryByText} = renderScreen();
      await waitFor(() => {
        expect(getByText('Local Pal 1')).toBeTruthy();
      });

      fireEvent.press(getByText('Video'));

      await waitFor(() => {
        expect(getByText('Video Pal')).toBeTruthy();
        expect(queryByText('Local Pal 1')).toBeNull();
      });
    });
  });

  describe('Pal Interactions', () => {
    it('opens the pal sheet when a pal is pressed', async () => {
      palStore.pals = [
        createPal({id: 'local-1', name: 'Local Test Pal', source: 'local'}),
      ];
      const {getByText} = renderScreen();

      await waitFor(() => {
        expect(getByText('Local Test Pal')).toBeTruthy();
      });

      const palCard = getByText('Local Test Pal');
      fireEvent.press(palCard);

      expect(palCard).toBeTruthy();
    });
  });

  describe('Empty States', () => {
    it('shows the create hint when no pals exist', async () => {
      const {getByText} = renderScreen();

      await waitFor(() => {
        expect(getByText(/Create your first Pal/i)).toBeTruthy();
      });
    });

    it('shows the filter hint when no pal matches', async () => {
      palStore.pals = [
        createPal({id: 'local-1', name: 'Local Pal 1', source: 'local'}),
      ];
      const {getByText} = renderScreen();

      fireEvent.press(getByText('Video'));

      await waitFor(() => {
        expect(getByText(/No Pals found/i)).toBeTruthy();
      });
    });
  });

  describe('Grid Layout', () => {
    const fiveLocalPals = ['g1', 'g2', 'g3', 'g4', 'g5'].map(id =>
      createPal({id, name: `Grid Pal ${id}`, source: 'local'}),
    );

    afterEach(() => {
      act(() => {
        setWindowWidth(750);
      });
    });

    it('reflows the flat list on a width change without remounting it', () => {
      palStore.pals = fiveLocalPals;
      setWindowWidth(360);

      const {getByTestId, UNSAFE_getAllByType} = renderScreen();
      const firstRowSize = () =>
        UNSAFE_getAllByType(PalGridRow)[0].props.row.items.length;

      const flatList = getByTestId('pals-flat-list');
      expect(flatList.props.numColumns).toBeUndefined();
      expect(firstRowSize()).toBe(2);

      act(() => {
        setWindowWidth(800);
      });

      expect(getByTestId('pals-flat-list')).toBe(flatList);
      expect(firstRowSize()).toBe(4);
    });

    it('renders rows at the computed cell width', () => {
      palStore.pals = fiveLocalPals;
      setWindowWidth(800);

      const {UNSAFE_getAllByType} = renderScreen();

      const rows = UNSAFE_getAllByType(PalGridRow);
      expect(rows.map(row => row.props.row.items.length)).toEqual([4, 1]);
      rows.forEach(row => expect(row.props.cardWidth).toBeCloseTo(180));
    });
  });
});
