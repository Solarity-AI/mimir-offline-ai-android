import React from 'react';
import {View, Linking} from 'react-native';
import {Text, Portal} from 'react-native-paper';

import {Dialog, DialogAction} from '../Dialog';
import {Model} from '../../utils/types';
import {useTheme} from '../../hooks';
import {L10nContext} from '../../utils';
import {t} from '../../locales';
import {ErrorState} from '../../utils/errors';
import {classifyHfAccessError, HF_TOKENS_URL} from '../../utils/hfErrors';
import {createStyles} from './styles';
import {CheckCircleIcon} from '../../assets/icons';
import {hfStore} from '../../store';

const CheckIcon = ({color}: {color: string}) => (
  <CheckCircleIcon width={16} height={16} stroke={color} />
);

interface DownloadErrorDialogProps {
  visible: boolean;
  onDismiss: () => void;
  error: ErrorState | null;
  model?: Model;
  onGoToSettings?: () => void;
  onTryAgain?: () => void;
}

export const DownloadErrorDialog: React.FC<DownloadErrorDialogProps> = ({
  visible,
  onDismiss,
  error,
  model,
  onGoToSettings,
  onTryAgain,
}) => {
  const theme = useTheme();
  const l10n = React.useContext(L10nContext);
  const alerts = l10n.components.downloadErrorDialog;

  const guidance = classifyHfAccessError(error, {
    hasToken: hfStore.isTokenPresent,
    tokenEnabled: hfStore.useHfToken,
    model,
    modelId: error?.metadata?.modelId,
  });

  const isTokenDisabledWhenAuthError = guidance.kind === 'tokenDisabled';
  const isTokenPresentWhenAuthError = guidance.kind === 'expiredToken';
  const notEnoughSpace = error?.code === 'storage';

  const errorType = guidance.kind;

  const getDialogTitle = () => {
    switch (errorType) {
      case 'tokenDisabled':
        return alerts.tokenDisabledTitle;
      case 'expiredToken':
        return alerts.unauthorizedTitle;
      case 'forbidden':
        return alerts.forbiddenTitle;
      case 'missingToken':
        return alerts.getTokenTitle;
      default:
        return alerts.downloadFailedTitle;
    }
  };

  const getDialogMessage = () => {
    switch (errorType) {
      case 'tokenDisabled':
        return alerts.tokenDisabledMessage;
      case 'expiredToken':
        return alerts.unauthorizedMessage;
      case 'forbidden':
        return alerts.forbiddenMessage;
      case 'missingToken':
        return alerts.getTokenMessage;
      default:
        return !error?.message
          ? t(alerts.downloadFailedMessage, {message: ''})
          : undefined;
    }
  };

  const getSteps = () => {
    switch (errorType) {
      case 'expiredToken':
        return alerts.unauthorizedSteps;
      case 'forbidden':
        return alerts.forbiddenSteps;
      case 'missingToken':
        return alerts.getTokenSteps;
      default:
        return [];
    }
  };

  const handleEnableToken = () => {
    hfStore.setUseHfToken(true);
    if (onTryAgain) {
      onTryAgain();
    }
  };

  const getActions = () => {
    const actions: DialogAction[] = [];

    if (
      (errorType === 'expiredToken' || errorType === 'missingToken') &&
      guidance.tokenPageUrl
    ) {
      const tokenUrl = guidance.tokenPageUrl;
      actions.push({
        label: alerts.openTokenPage,
        onPress: () => {
          Linking.openURL(tokenUrl || HF_TOKENS_URL);
        },
        mode: 'text' as const,
      });
    }

    if (
      guidance.modelPageUrl &&
      !isTokenDisabledWhenAuthError &&
      !notEnoughSpace &&
      error?.code !== 'systemStop'
    ) {
      const modelUrl = guidance.modelPageUrl;
      actions.push({
        label: alerts.viewOnHuggingFace,
        onPress: () => {
          Linking.openURL(modelUrl);
        },
        mode: 'text' as const,
      });
    }

    if (
      isTokenDisabledWhenAuthError ||
      isTokenPresentWhenAuthError ||
      notEnoughSpace
    ) {
      actions.push({
        label: l10n.common.dismiss,
        onPress: () => {
          onDismiss();
        },
        mode: 'text' as const,
      });
    }

    if (isTokenDisabledWhenAuthError) {
      actions.push({
        label: alerts.enableAndRetry,
        onPress: handleEnableToken,
        mode: 'contained' as const,
      });
    } else if (
      ['expiredToken', 'forbidden', 'missingToken'].includes(errorType) &&
      onGoToSettings
    ) {
      actions.push({
        label: alerts.goToSettings,
        onPress: onGoToSettings,
        mode: 'text' as const,
      });
    }

    if (!isTokenDisabledWhenAuthError && onTryAgain) {
      actions.push({
        label: alerts.tryAgain,
        onPress: onTryAgain,
        mode: 'contained' as const,
      });
    }

    return actions;
  };

  const steps = getSteps();
  const message = getDialogMessage();
  const styles = createStyles(theme);

  return (
    <Portal>
      <Dialog
        testID="download-error-dialog"
        visible={visible}
        onDismiss={onDismiss}
        title={getDialogTitle()}
        actions={getActions()}
        scrollable={true}>
        <View>
          {message && <Text variant="bodyMedium">{message}</Text>}

          {steps.length > 0 && (
            <View style={styles.stepsContainer}>
              {steps.map((step, index) => (
                <View key={index} style={styles.stepItem}>
                  <View style={styles.stepRow}>
                    <CheckIcon color={theme.colors.primary} />
                    <View style={styles.textContainer}>
                      <Text style={styles.stepText}>{step}</Text>
                    </View>
                  </View>
                </View>
              ))}
            </View>
          )}

          {errorType === 'other' && error?.message && (
            <View style={styles.errorDetails}>
              <Text style={styles.errorText} testID="error-message-text">
                {error.message}
              </Text>
            </View>
          )}
        </View>
      </Dialog>
    </Portal>
  );
};
