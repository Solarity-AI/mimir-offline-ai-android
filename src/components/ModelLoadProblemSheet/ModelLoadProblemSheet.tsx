import React, {useContext, useEffect, useMemo, useState} from 'react';
import {Platform, Pressable, View} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import DeviceInfo from 'react-native-device-info';
import {Button, Divider, Text} from 'react-native-paper';
import Icon from 'react-native-vector-icons/MaterialCommunityIcons';

import {Sheet} from '../Sheet';
import {useTheme} from '../../hooks';
import {L10nContext} from '../../utils';
import type {ErrorState} from '../../utils/errors';
import {
  diagnoseModelLoadError,
  type ModelLoadDiagnosis,
} from '../../utils/modelLoadErrors';
import {
  buildModelLoadReport,
  formatModelLoadReportText,
} from '../../utils/modelLoadReport';

import {createStyles} from './styles';

interface ModelLoadProblemSheetProps {
  isVisible: boolean;
  onClose: () => void;
  error: ErrorState | null;
  screen: 'Models' | 'Chat';
}

interface DeviceFacts {
  phoneModel: string;
  osName: string;
  osVersion: string;
  totalMemoryBytes?: number;
  appVersion: string;
}

/**
 * Offline-only problem report sheet for model-loading failures.
 *
 * Shows:
 * 1. 1 plain sentence explaining why loading failed and the next step.
 * 2. The 6 answers (What, How, Why, Where, When, Who) filled from observed app facts.
 * 3. A collapsible detail view with the engine's own raw error and context params.
 * 4. A "Copy report" button. Sends nothing anywhere (no network calls).
 */
export const ModelLoadProblemSheet: React.FC<ModelLoadProblemSheetProps> = ({
  isVisible,
  onClose,
  error,
  screen,
}) => {
  const theme = useTheme();
  const l10n = useContext(L10nContext);
  const styles = createStyles(theme);
  const copy = l10n.components.modelErrorReportSheet;

  const [showEngineDetails, setShowEngineDetails] = useState(false);
  const [copied, setCopied] = useState(false);
  const [deviceFacts, setDeviceFacts] = useState<DeviceFacts>({
    phoneModel: DeviceInfo.getModel(),
    osName: Platform.OS === 'ios' ? 'iOS' : 'Android',
    osVersion:
      Platform.OS === 'ios'
        ? String(Platform.Version)
        : DeviceInfo.getSystemVersion(),
    appVersion: DeviceInfo.getVersion(),
  });

  useEffect(() => {
    if (!isVisible) {
      setShowEngineDetails(false);
      setCopied(false);
      return;
    }
    let mounted = true;
    Promise.resolve(DeviceInfo.getTotalMemory())
      .then(totalMemory => {
        if (mounted && typeof totalMemory === 'number' && totalMemory > 0) {
          setDeviceFacts(prev => ({...prev, totalMemoryBytes: totalMemory}));
        }
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [isVisible]);

  const diagnosis: ModelLoadDiagnosis = useMemo(() => {
    const existing = error?.metadata?.diagnosis as
      | ModelLoadDiagnosis
      | undefined;
    if (existing) {
      return existing;
    }
    return diagnoseModelLoadError({
      error:
        error?.metadata?.rawError ?? error?.message ?? 'Failed to load model',
      model: {
        name: error?.metadata?.modelName,
        filename: error?.metadata?.modelFilename,
        size: error?.metadata?.modelSize,
      },
      deviceMemoryBytes: deviceFacts.totalMemoryBytes,
    });
  }, [error, deviceFacts.totalMemoryBytes]);

  const report = useMemo(
    () =>
      buildModelLoadReport({
        screen: (error?.metadata?.screen as string | undefined) ?? screen,
        modelName: error?.metadata?.modelName as string | undefined,
        filename: error?.metadata?.modelFilename as string | undefined,
        modelSizeBytes: error?.metadata?.modelSize as number | undefined,
        phoneModel: deviceFacts.phoneModel,
        osName: deviceFacts.osName,
        osVersion: deviceFacts.osVersion,
        totalMemoryBytes: deviceFacts.totalMemoryBytes,
        appVersion: deviceFacts.appVersion,
        occurredAt: error?.metadata?.occurredAt,
        diagnosis,
        contextParams: error?.metadata?.contextParams as
          | Record<string, unknown>
          | undefined,
      }),
    [error, screen, deviceFacts, diagnosis],
  );

  const reportRows = useMemo(
    () => [
      {key: 'what', label: copy.questionWhat || 'What', value: report.what},
      {key: 'how', label: copy.questionHow || 'How', value: report.how},
      {key: 'why', label: copy.questionWhy || 'Why', value: report.why},
      {key: 'where', label: copy.questionWhere || 'Where', value: report.where},
      {key: 'when', label: copy.questionWhen || 'When', value: report.when},
      {key: 'who', label: copy.questionWho || 'Who', value: report.who},
    ],
    [copy, report],
  );

  const handleCopy = () => {
    Clipboard.setString(formatModelLoadReportText(report));
    setCopied(true);
  };

  if (!error) {
    return null;
  }

  return (
    <Sheet
      isVisible={isVisible}
      onClose={onClose}
      title={copy.title || 'Model Loading Problem'}
      snapPoints={['80%']}>
      <Sheet.ScrollView contentContainerStyle={styles.container}>
        <View style={styles.plainSummaryBox} testID="plain-load-error-summary">
          <Text variant="bodyMedium" style={styles.plainSummaryText}>
            {report.plainMessage}
          </Text>
        </View>

        <Text
          variant="bodySmall"
          style={styles.privacyNote}
          testID="offline-report-note">
          {copy.privacyNote ||
            'This report stays on your phone and sends nothing anywhere.'}
        </Text>

        <Text variant="titleSmall" style={styles.sectionHeading}>
          {copy.sixAnswersTitle || 'Problem summary'}
        </Text>

        <View style={styles.table} testID="six-answers-table">
          {reportRows.map((row, idx) => (
            <View
              key={row.key}
              style={[styles.tableRow, idx > 0 && styles.tableRowBorder]}
              testID={`report-row-${row.key}`}>
              <Text variant="labelMedium" style={styles.tableQuestion}>
                {row.label}
              </Text>
              <Text
                variant="bodySmall"
                style={styles.tableAnswer}
                selectable={true}>
                {row.value}
              </Text>
            </View>
          ))}
        </View>

        <Divider style={styles.divider} />

        <Pressable
          onPress={() => setShowEngineDetails(prev => !prev)}
          style={styles.detailsToggle}
          testID="toggle-engine-error-details">
          <Text variant="titleSmall" style={styles.detailsToggleText}>
            {showEngineDetails
              ? copy.hideEngineDetails || 'Hide engine error'
              : copy.showEngineDetails || 'Show engine error'}
          </Text>
          <Icon
            name={showEngineDetails ? 'chevron-up' : 'chevron-down'}
            size={20}
            color={theme.colors.onSurfaceVariant}
          />
        </Pressable>

        {showEngineDetails && (
          <View style={styles.engineDetailsBox} testID="engine-error-details">
            <Text
              variant="bodySmall"
              style={styles.engineErrorText}
              selectable={true}>
              {report.rawEngineError}
            </Text>
            {report.contextParamsSummary && (
              <Text
                variant="labelSmall"
                style={styles.contextParamsText}
                selectable={true}>
                {report.contextParamsSummary}
              </Text>
            )}
          </View>
        )}
      </Sheet.ScrollView>

      <Sheet.Actions style={styles.actions}>
        <Button mode="text" onPress={onClose} testID="close-problem-report">
          {copy.close || l10n.common.close || 'Close'}
        </Button>
        <Button
          mode="contained"
          icon={copied ? 'check' : 'content-copy'}
          onPress={handleCopy}
          testID="copy-problem-report">
          {copied ? copy.copied || 'Copied' : copy.copyReport || 'Copy report'}
        </Button>
      </Sheet.Actions>
    </Sheet>
  );
};
