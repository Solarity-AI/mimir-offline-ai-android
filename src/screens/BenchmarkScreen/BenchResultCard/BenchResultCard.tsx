import React, {useContext} from 'react';
import {Alert, Platform, View} from 'react-native';

import RNDeviceInfo from 'react-native-device-info';
import {Card, Text, Button} from 'react-native-paper';
import Share from 'react-native-share';

import {useTheme} from '../../../hooks';
import {L10nContext} from '../../../utils';

import {createStyles} from './styles';

import {BenchmarkResult} from '../../../utils/types';
import {formatBytes} from '../../../utils';
import {
  benchmarkConfigLine,
  benchmarkModelLine,
  benchmarkSettingsLines,
  formatBenchmarkDuration,
  formatBenchmarkResultText,
} from '../../../utils/benchmarkResultText';
import {getChipsetInfo} from '../../../utils/deviceCapabilities';

type Props = {
  result: BenchmarkResult;
  onDelete: (timestamp: string) => void;
};

export const BenchResultCard = ({result, onDelete}: Props) => {
  const theme = useTheme();
  const styles = createStyles(theme);
  const l10n = useContext(L10nContext);

  const settingsLines = benchmarkSettingsLines(result, l10n);

  const handleShare = async () => {
    try {
      await Share.open({
        message: formatBenchmarkResultText(
          result,
          {
            brand: RNDeviceInfo.getBrand(),
            model: RNDeviceInfo.getModel(),
            systemName: Platform.OS === 'ios' ? 'iOS' : 'Android',
            systemVersion: RNDeviceInfo.getSystemVersion(),
            chipset: await getChipsetInfo(),
          },
          l10n,
        ),
        failOnCancel: false,
      });
    } catch (error) {
      console.error('Failed to share benchmark result:', error);
      Alert.alert(
        l10n.benchmark.buttons.share,
        l10n.benchmark.messages.shareFailed,
      );
    }
  };

  return (
    <Card elevation={0} style={styles.resultCard}>
      <Card.Content>
        <View style={styles.resultHeader}>
          <View style={styles.headerLeft}>
            <Text variant="titleSmall" style={styles.modelName}>
              {result.modelName}
            </Text>
            <Text style={styles.modelMeta}>
              {benchmarkModelLine(result, l10n)}
            </Text>
          </View>
          <Button
            testID="share-result-button"
            mode="text"
            onPress={handleShare}
            icon="share-variant"
            compact
            style={styles.shareButton}>
            {l10n.benchmark.buttons.share}
          </Button>
          <Button
            testID="delete-result-button"
            mode="text"
            onPress={() => onDelete(result.timestamp)}
            icon="delete"
            compact
            style={styles.deleteButton}>
            {l10n.benchmark.benchmarkResultCard.actions.deleteButton}
          </Button>
        </View>

        <View style={styles.configContainer}>
          <View style={styles.configBar}>
            <Text variant="labelSmall">
              {l10n.benchmark.benchmarkResultCard.config.title}
            </Text>
            <Text style={styles.configText}>
              {benchmarkConfigLine(result, l10n)}
            </Text>
          </View>

          {settingsLines.length > 0 && (
            <View style={styles.configBar}>
              <Text variant="labelSmall">
                {l10n.benchmark.benchmarkResultCard.modelSettings.title}
              </Text>
              <View style={styles.configTextContainer}>
                {settingsLines.map(line => (
                  <Text key={line} style={styles.configText}>
                    {line}
                  </Text>
                ))}
              </View>
            </View>
          )}
        </View>

        <View style={styles.resultsContainer}>
          <View style={styles.resultRow}>
            <View style={styles.resultItem}>
              <Text style={styles.resultValue}>
                {result.ppAvg?.toFixed(2)}
                <Text style={styles.resultUnit}>
                  {' '}
                  {l10n.benchmark.benchmarkResultCard.results.tokensPerSecond}
                </Text>
              </Text>
              <Text style={styles.resultLabel}>
                {l10n.benchmark.benchmarkResultCard.results.promptProcessing}
              </Text>
            </View>
            <View style={styles.resultItem}>
              <Text style={styles.resultValue}>
                {result.tgAvg?.toFixed(2)}
                <Text style={styles.resultUnit}>
                  {' '}
                  {l10n.benchmark.benchmarkResultCard.results.tokensPerSecond}
                </Text>
              </Text>
              <Text style={styles.resultLabel}>
                {l10n.benchmark.benchmarkResultCard.results.tokenGeneration}
              </Text>
            </View>
          </View>

          {(result.wallTimeMs || result.peakMemoryUsage) && (
            <View style={styles.resultRow}>
              {result.wallTimeMs && (
                <View style={styles.resultItem}>
                  <Text style={styles.resultValue}>
                    {formatBenchmarkDuration(result.wallTimeMs)}
                  </Text>
                  <Text style={styles.resultLabel}>
                    {l10n.benchmark.benchmarkResultCard.results.totalTime}
                  </Text>
                </View>
              )}
              {result.peakMemoryUsage && (
                <View style={styles.resultItem}>
                  <Text style={styles.resultValue}>
                    {result.peakMemoryUsage.percentage.toFixed(1)}%
                  </Text>
                  <Text style={styles.resultLabel}>
                    {l10n.benchmark.benchmarkResultCard.results.peakMemory}
                  </Text>
                  <Text style={styles.resultStd}>
                    {formatBytes(result.peakMemoryUsage.used, 0)} /{' '}
                    {formatBytes(result.peakMemoryUsage.total, 0)}
                  </Text>
                </View>
              )}
            </View>
          )}
          <Text style={styles.timestamp}>
            {new Date(result.timestamp).toLocaleString()}
          </Text>
        </View>
      </Card.Content>
    </Card>
  );
};
