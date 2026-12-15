import React, {useContext, useEffect, useState} from 'react';
import {View} from 'react-native';
import {observer} from 'mobx-react';
import {Button, Text} from 'react-native-paper';

import {useTheme} from '../../hooks';
import {modelStore} from '../../store';
import {readTotalMemory} from '../../services/memory';
import {formatBytes, L10nContext} from '../../utils';
import {
  getRecommendedModelsForDevice,
  RecommendedModelEntry,
  toRecommendedDownloadPair,
} from '../../utils/recommendedModels';

import {createStyles} from './styles';

interface RecommendedModelsCardProps {
  deviceMemoryBytes?: number;
}

/**
 * Short curated list ("Runs well on this phone") for 12 GB devices showing
 * 3 current models verified to load cleanly, each with its real size and
 * 1-tap download action.
 */
export const RecommendedModelsCard: React.FC<RecommendedModelsCardProps> =
  observer(({deviceMemoryBytes: providedMemoryBytes}) => {
    const theme = useTheme();
    const l10n = useContext(L10nContext);
    const styles = createStyles(theme);

    const [deviceMemoryBytes, setDeviceMemoryBytes] = useState<
      number | undefined
    >(providedMemoryBytes);

    useEffect(() => {
      if (providedMemoryBytes !== undefined) {
        setDeviceMemoryBytes(providedMemoryBytes);
        return;
      }
      let cancelled = false;
      readTotalMemory().then(read => {
        if (!cancelled && read.state === 'read' && read.bytes > 0) {
          setDeviceMemoryBytes(read.bytes);
        }
      });
      return () => {
        cancelled = true;
      };
    }, [providedMemoryBytes]);

    const recommended = getRecommendedModelsForDevice(deviceMemoryBytes);
    if (recommended.length === 0) {
      return null;
    }

    const copy = l10n.models.recommended;

    const handleDownload = (entry: RecommendedModelEntry) => {
      const {hfModel, modelFile} = toRecommendedDownloadPair(entry);
      modelStore.downloadHFModel(hfModel, modelFile, {enableVision: false});
    };

    return (
      <View style={styles.card} testID="recommended-12gb-models-card">
        <View style={styles.header}>
          <Text variant="titleMedium" style={styles.title}>
            {copy?.title || 'Runs well on this phone'}
          </Text>
          <Text variant="bodySmall" style={styles.subtitle}>
            {copy?.subtitle ||
              '3 current models verified to load cleanly on 12 GB phones'}
          </Text>
        </View>
        {recommended.map((entry, idx) => {
          const existing = modelStore.models.find(
            m => m.id === entry.id || m.filename === entry.hfFilename,
          );
          const isDownloaded = Boolean(existing?.isDownloaded);
          const isDownloading = existing
            ? modelStore.isDownloading(existing.id)
            : false;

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
                </View>
              </View>
              <Button
                mode={isDownloaded ? 'outlined' : 'contained-tonal'}
                compact
                disabled={isDownloaded || isDownloading}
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
