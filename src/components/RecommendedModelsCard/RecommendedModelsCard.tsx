import React, {useContext} from 'react';
import {View} from 'react-native';
import {observer} from 'mobx-react';
import {Button, Text} from 'react-native-paper';

import {useTheme} from '../../hooks';
import {modelStore} from '../../store';
import {useDownloadMemory} from '../../hooks/useDownloadMemory';
import {matchesCatalogModel} from '../../utils/catalogMatch';
import {evaluatePreDownloadFit} from '../../utils/preDownloadFit';
import {formatBytes, L10nContext} from '../../utils';
import {
  getRecommendedModelsForDevice,
  getVerifiedModelsForDevice,
  canFitInStorage,
  RecommendedModelEntry,
  toRecommendedDownloadPair,
} from '../../utils/recommendedModels';

import {createStyles} from './styles';
import {useFreeStorage, useSpaceLabel} from './downloadSpace';
import {VerifiedCatalog} from './VerifiedCatalog';

interface RecommendedModelsCardProps {
  deviceMemoryBytes?: number;
}

/**
 * Short curated list ("Runs well on this phone") for 12 GB devices showing
 * the current defaults, each with its size and
 * 1-tap download action.
 */
export const RecommendedModelsCard: React.FC<RecommendedModelsCardProps> =
  observer(({deviceMemoryBytes: providedMemoryBytes}) => {
    const theme = useTheme();
    const l10n = useContext(L10nContext);
    const styles = createStyles(theme);

    const memory = useDownloadMemory(providedMemoryBytes);
    const free = useFreeStorage();
    const spaceLabel = useSpaceLabel();
    const verified = getVerifiedModelsForDevice(
      memory?.deviceMemoryBytes,
      free ?? undefined,
    );
    const recommended = getRecommendedModelsForDevice(
      memory?.deviceMemoryBytes,
    ).filter(entry => {
      const {hfModel, modelFile} = toRecommendedDownloadPair(
        entry,
        free ?? undefined,
      );
      return evaluatePreDownloadFit(modelFile, hfModel, {
        ...memory,
        contextInitParams: modelStore.contextInitParams,
        includeVisionProjector: false,
      }).canOneTapDownload;
    });
    if (verified.models.length) {
      return (
        <VerifiedCatalog
          models={verified.models}
          recommended={verified.recommendedClass}
          free={free}
          ram={memory?.deviceMemoryBytes}
        />
      );
    }
    if (recommended.length === 0) {
      return null;
    }

    const copy = l10n.models.recommended;

    const handleDownload = (entry: RecommendedModelEntry) => {
      const {hfModel, modelFile} = toRecommendedDownloadPair(
        entry,
        free ?? undefined,
      );
      if (!canFitInStorage(entry.sizeBytes, free ?? undefined)) {
        return;
      }
      modelStore.downloadHFModel(hfModel, modelFile, {enableVision: false});
    };

    return (
      <View style={styles.card} testID="recommended-12gb-models-card">
        <View style={styles.header}>
          <Text variant="titleMedium" style={styles.title}>
            {copy?.title || 'Runs well on this phone'}
          </Text>
          <Text variant="bodySmall" style={styles.subtitle}>
            {'Models that fit the available memory'}
          </Text>
        </View>
        {recommended.map((entry, idx) => {
          const matches = modelStore.models.filter(model =>
            matchesCatalogModel(model, entry),
          );
          const isDownloaded = matches.some(model => model.isDownloaded);
          const isDownloading =
            !isDownloaded &&
            matches.some(model => modelStore.isDownloading(model.id));

          return (
            <View
              key={entry.id}
              style={[styles.row, idx > 0 && styles.rowBorder]}
              testID={`recommended-model-row-${entry.hfFilename}`}>
              <View style={styles.info}>
                <Text variant="titleSmall" style={styles.modelName}>
                  {entry.tierLabel} · {entry.displayName}
                </Text>
                <View style={styles.metaRow}>
                  <Text variant="labelSmall" style={styles.sizeText}>
                    {formatBytes(entry.sizeBytes, 2, false, true)} · Needs{' '}
                    {entry.minRamGb} GB RAM
                  </Text>
                  <View style={styles.fitsBadge}>
                    <Text style={styles.fitsBadgeText}>
                      {copy?.fits || 'Fits'}
                    </Text>
                  </View>
                  <Text variant="labelSmall" style={styles.summaryText}>
                    {entry.summary}
                  </Text>
                  <Text variant="labelSmall" style={styles.summaryText}>
                    {l10n.models.notVerified.title} ·{' '}
                    {spaceLabel(entry.sizeBytes, free)}
                  </Text>
                </View>
              </View>
              <Button
                mode={isDownloaded ? 'outlined' : 'contained-tonal'}
                compact
                disabled={
                  isDownloaded ||
                  isDownloading ||
                  !canFitInStorage(entry.sizeBytes, free ?? undefined)
                }
                onPress={() => handleDownload(entry)}
                testID={`recommended-download-${entry.hfFilename}`}>
                {isDownloaded
                  ? copy?.downloaded || 'Ready'
                  : isDownloading
                    ? copy?.downloading || 'Downloading…'
                    : copy?.download || 'Download'}
              </Button>
            </View>
          );
        })}
      </View>
    );
  });
