import React, {useState} from 'react';
import {View, FlatList, useWindowDimensions} from 'react-native';
import {Text} from 'react-native-paper';
import {observer} from 'mobx-react-lite';

import {PlusIcon} from '../../assets/icons';

import {useTheme} from '../../hooks';
import {createStyles} from './styles';
import {chunkIntoRows, computePalGridLayout} from './palGridLayout';

// Components
import {
  BottomActionBar,
  FilterChips,
  FilterType,
  PalGridRow,
} from './components';

// Unified pal sheet component
import {PalSheet} from '../../components/PalsSheets';

// Pal template factories
import {
  createNewAssistantPal,
  createNewRoleplayPal,
  createNewVideoPal,
  preparePalForEditing,
} from '../../utils/pal-templates';

// Stores
import {palStore, Pal} from '../../store';
import {hasVideoCapability} from '../../utils/pal-capabilities';
import {isLocalPal} from '../../utils/pal-type-guards';

import type {PalGridItem} from './palGridLayout';

// Pals live on this device only: this build has no PalsHub browsing,
// sign-in or purchases.
export const PalsScreen: React.FC = observer(() => {
  const theme = useTheme();
  const styles = createStyles(theme);
  const {width: windowWidth} = useWindowDimensions();

  const [activeFilter, setActiveFilter] = useState<FilterType>('all');

  // Unified pal sheet state
  const [showPalSheet, setShowPalSheet] = useState(false);
  const [currentPal, setCurrentPal] = useState<Partial<Pal> | null>(null);

  const handleCreatePal = (type: 'assistant' | 'roleplay' | 'video') => {
    let newPal: Partial<Pal>;

    switch (type) {
      case 'assistant':
        newPal = createNewAssistantPal();
        break;
      case 'roleplay':
        newPal = createNewRoleplayPal();
        break;
      case 'video':
        newPal = createNewVideoPal();
        break;
      default:
        newPal = createNewAssistantPal();
    }

    setCurrentPal(newPal);
    setShowPalSheet(true);
  };

  const handlePalPress = (pal: PalGridItem) => {
    if (isLocalPal(pal)) {
      setCurrentPal(preparePalForEditing(pal));
      setShowPalSheet(true);
    }
  };

  const getFilteredData = (): Pal[] => {
    const pals = [
      ...palStore.getLocalPals(),
      ...palStore.getDownloadedPalsHubPals(),
    ];
    return activeFilter === 'video'
      ? pals.filter(p => hasVideoCapability(p))
      : pals;
  };

  const renderEmptyState = () => (
    <View style={styles.emptyState}>
      <PlusIcon stroke={theme.colors.onSurfaceVariant} width={48} height={48} />
      <Text style={styles.emptyStateText}>
        {activeFilter === 'all'
          ? 'No Pals yet.\nCreate your first Pal using the + button!'
          : 'No Pals found.\nTry adjusting your filters.'}
      </Text>
    </View>
  );

  const {columns, cardWidth} = computePalGridLayout(windowWidth);
  const rows = chunkIntoRows(getFilteredData(), columns);

  return (
    <View style={styles.container}>
      {/* Filter Chips */}
      <FilterChips
        activeFilter={activeFilter}
        onFilterChange={setActiveFilter}
      />

      {/* Main Content */}
      <FlatList
        data={rows}
        keyExtractor={row => row.key}
        renderItem={({item}) => (
          <PalGridRow
            row={item}
            cardWidth={cardWidth}
            onPalPress={handlePalPress}
          />
        )}
        contentContainerStyle={styles.listContainer}
        ListEmptyComponent={renderEmptyState}
        showsVerticalScrollIndicator={false}
        testID="pals-flat-list"
      />

      {/* Bottom Action Bar */}
      <BottomActionBar onCreatePal={handleCreatePal} />

      {/* Unified Pal Creation/Editing Sheet */}
      {showPalSheet && currentPal && (
        <PalSheet
          isVisible={showPalSheet}
          onClose={() => {
            setShowPalSheet(false);
            setCurrentPal(null);
          }}
          pal={currentPal}
        />
      )}
    </View>
  );
});

export default PalsScreen;
