import React, {useState, useContext, useCallback, useRef} from 'react';
import {Linking, TouchableOpacity, View} from 'react-native';

import {observer} from 'mobx-react';
import {Text, Chip, Button} from 'react-native-paper';
import Icon from 'react-native-vector-icons/MaterialCommunityIcons';
import {BottomSheetFlatList} from '@gorhom/bottom-sheet';

import {
  Divider,
  EnhancedSearchBar,
  ModelTypeTag,
  RecommendedModelsCard,
  Sheet,
} from '../../../../components';

import {useTheme} from '../../../../hooks';

import {createStyles} from './styles';

import {hfStore} from '../../../../store';

import {HuggingFaceModel} from '../../../../utils/types';
import {HF_TOKENS_URL} from '../../../../utils/hfErrors';
import {
  extractHFModelTitle,
  formatNumber,
  timeAgo,
  L10nContext,
  isVisionRepo,
} from '../../../../utils';

interface SearchViewProps {
  testID?: string;
  onModelSelect: (model: HuggingFaceModel) => void;
  onChangeSearchQuery: (query: string) => void;
}

export const SearchView = observer(
  ({testID, onModelSelect, onChangeSearchQuery}: SearchViewProps) => {
    const theme = useTheme();
    const l10n = useContext(L10nContext);

    const styles = createStyles(theme);
    const [searchQuery, setSearchQuery] = useState('');
    const lastOnEndReachedCall = useRef<number>(0);

    const handleSearchChange = (query: string) => {
      setSearchQuery(query);
      onChangeSearchQuery(query);
    };

    const handleFiltersChange = useCallback(
      (newFilters: Partial<typeof hfStore.searchFilters>) => {
        hfStore.setSearchFilters(newFilters);
        hfStore.fetchModels();
      },
      [],
    );

    const handleEndReached = useCallback(() => {
      const now = Date.now();
      const timeSinceLastCall = now - lastOnEndReachedCall.current;

      // Debounce onEndReached calls to prevent rapid successive calls
      if (timeSinceLastCall < 1000) {
        console.log('🔵 Debouncing onEndReached call');
        return;
      }

      lastOnEndReachedCall.current = now;
      console.log('onEndReached called');
      hfStore.fetchMoreModels();
    }, []);

    const renderItem = ({item}: {item: HuggingFaceModel}) => {
      // Check if this is a vision repository
      const isVision = isVisionRepo(item.siblings || []);

      return (
        <TouchableOpacity
          key={item.id}
          onPress={() => onModelSelect(item)}
          accessible={true}
          accessibilityLabel={`${item.author} ${extractHFModelTitle(item.id)}`}
          testID={`hf-model-item-${item.id}`}>
          <Text variant="labelMedium" style={styles.modelAuthor}>
            {item.author}
          </Text>
          <View style={styles.modelNameContainer}>
            <Text style={styles.modelName}>{extractHFModelTitle(item.id)}</Text>
          </View>
          <View style={styles.statsContainer}>
            {isVision && (
              <ModelTypeTag type="vision" label={l10n.models.vision} />
            )}
            <View style={styles.statItem}>
              <Icon
                name="clock-outline"
                size={12}
                color={theme.colors.onSurfaceVariant}
              />
              <Text variant="labelSmall" style={styles.statText}>
                {timeAgo(item.lastModified, l10n, 'short')}
              </Text>
            </View>
            <View style={styles.statItem}>
              <Icon
                name="download-outline"
                size={12}
                color={theme.colors.onSurfaceVariant}
              />
              <Text variant="labelSmall" style={styles.statText}>
                {formatNumber(item.downloads)}
              </Text>
            </View>
            <View style={styles.statItem}>
              <Icon
                name="heart-outline"
                size={12}
                color={theme.colors.onSurfaceVariant}
              />
              <Text variant="labelSmall" style={styles.statText}>
                {formatNumber(item.likes)}
              </Text>
            </View>
            {Boolean(item.gated) && (
              <Chip compact mode="outlined" textStyle={styles.gatedChipText}>
                <Icon name="lock" size={12} color={theme.colors.primary} />{' '}
                {l10n.components.hfTokenSheet.gatedModelIndicator}
              </Chip>
            )}
          </View>
          <Divider style={styles.divider} />
        </TouchableOpacity>
      );
    };

    // Renders the appropriate empty state based on loading, error or no results
    const renderEmptyState = observer(() => {
      if (hfStore.isLoading) {
        console.log('renderEmptyState Loading');
        return null;
      }

      if (hfStore.error) {
        return (
          <View style={styles.emptyStateContainer}>
            <Icon
              name="alert-circle-outline"
              size={24}
              color={theme.colors.onSurfaceVariant}
            />
            <Text style={styles.noResultsText}>
              {l10n.models.search.errorOccurred}
            </Text>
            <Text style={styles.errorText}>{hfStore.error.message}</Text>
            {hfStore.error.code === 'authentication' && (
              <Text style={styles.errorHintText}>
                {l10n.components.hfTokenSheet.searchErrorHint}
              </Text>
            )}
            {hfStore.error.code === 'authentication' && hfStore.useHfToken && (
              <Button
                mode="outlined"
                style={styles.disableTokenButton}
                onPress={() => {
                  hfStore.setUseHfToken(false);
                  hfStore.clearError();
                  hfStore.fetchModels();
                }}>
                {l10n.components.hfTokenSheet.disableAndRetry}
              </Button>
            )}
            {(hfStore.error.code === 'authentication' ||
              hfStore.error.code === 'authorization') && (
              <Button
                mode="text"
                style={styles.disableTokenButton}
                onPress={() => {
                  Linking.openURL(HF_TOKENS_URL);
                }}>
                {l10n.components.downloadErrorDialog.openTokenPage}
              </Button>
            )}
          </View>
        );
      }

      if (searchQuery.length > 0) {
        return (
          <Text style={styles.noResultsText}>
            {l10n.models.search.noResults}
          </Text>
        );
      }

      return null;
    });

    return (
      <View style={styles.contentContainer} testID={testID}>
        <EnhancedSearchBar
          value={searchQuery}
          onChangeText={handleSearchChange}
          placeholder={l10n.models.search.searchPlaceholder}
          filters={hfStore.searchFilters}
          onFiltersChange={filters => {
            handleFiltersChange(filters);
          }}
          testID="enhanced-search-bar"
        />
        <BottomSheetFlatList
          data={hfStore.models}
          keyExtractor={(item: HuggingFaceModel) => item.id}
          renderItem={renderItem}
          ListHeaderComponent={
            searchQuery.trim().length === 0 ? (
              <RecommendedModelsCard />
            ) : undefined
          }
          contentContainerStyle={styles.list}
          renderScrollComponent={props => <Sheet.ScrollView {...props} />}
          onEndReached={handleEndReached}
          onEndReachedThreshold={0.3}
          ListEmptyComponent={renderEmptyState}
          ListFooterComponent={observer(() =>
            hfStore.isLoading ? (
              <Text style={styles.loadingMoreText}>
                {l10n.models.search.loadingMore}
              </Text>
            ) : null,
          )}
        />
      </View>
    );
  },
);
