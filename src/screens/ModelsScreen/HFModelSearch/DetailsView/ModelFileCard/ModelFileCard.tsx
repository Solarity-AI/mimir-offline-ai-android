import React, {FC, useState, useContext, useMemo} from 'react';
import {Alert, View, StyleSheet, Pressable} from 'react-native';
import {computed} from 'mobx';
import {observer} from 'mobx-react';
import LinearGradient from 'react-native-linear-gradient';
import {
  IconButton,
  Text,
  Tooltip,
  Snackbar,
  Portal,
  Chip,
} from 'react-native-paper';

import {useTheme, useMemoryCheck} from '../../../../../hooks';
import {createStyles} from './styles';
import {modelStore} from '../../../../../store';
import {
  formatBytes,
  hfAsModel,
  L10nContext,
  isProjectionModel,
  getVisionModelSizeBreakdown,
  isVisionRepo,
  evaluatePreDownloadFit,
  getModelFileTotalSize,
  estimateModelFileSize,
  PreDownloadFitAssessment,
} from '../../../../../utils';
import {
  optionalLargeLabel,
  isVerifiedModel,
  canFitInStorage,
} from '../../../../../utils/recommendedModels';
import {
  useFreeStorage,
  useSpaceLabel,
} from '../../../../../components/RecommendedModelsCard/downloadSpace';
import {readTotalMemory} from '../../../../../services/memory';
import {t} from '../../../../../locales';
import {isLegacyQuantization} from '../../../../../utils/modelSettings';
import {
  HuggingFaceModel,
  Model,
  ModelFile,
  ModelOrigin,
} from '../../../../../utils/types';
import {VisionDownloadSheet} from '../../../../../components';
import {ChevronRightIcon} from '../../../../../assets/icons';

interface ModelFileCardProps {
  modelFile: ModelFile;
  hfModel: HuggingFaceModel;
  preDownloadFit?: PreDownloadFitAssessment;
  deviceMemoryBytes?: number;
}

type Warning = {
  type: string;
  icon: string;
  message: string;
  shortMessage: string;
};

export const ModelFileCard: FC<ModelFileCardProps> = observer(
  ({
    modelFile,
    hfModel,
    preDownloadFit: providedFit,
    deviceMemoryBytes: providedDeviceMemoryBytes,
  }) => {
    const [showWarning, setShowWarning] = useState(false);
    const [showVisionSheet, setShowVisionSheet] = useState(false);
    const [localDeviceMemoryBytes, setLocalDeviceMemoryBytes] = useState<
      number | undefined
    >(providedDeviceMemoryBytes);
    const theme = useTheme();
    const l10n = useContext(L10nContext);

    React.useEffect(() => {
      if (
        providedFit !== undefined ||
        providedDeviceMemoryBytes !== undefined
      ) {
        return;
      }
      let cancelled = false;
      readTotalMemory().then(read => {
        if (!cancelled && read.state === 'read' && read.bytes > 0) {
          setLocalDeviceMemoryBytes(read.bytes);
        }
      });
      return () => {
        cancelled = true;
      };
    }, [providedFit, providedDeviceMemoryBytes]);

    const effectiveDeviceMemoryBytes =
      providedDeviceMemoryBytes ?? localDeviceMemoryBytes;

    const fitAssessment = useMemo(
      () =>
        providedFit ??
        evaluatePreDownloadFit(modelFile, hfModel, {
          deviceMemoryBytes: effectiveDeviceMemoryBytes,
          contextInitParams: modelStore.contextInitParams,
        }),
      [providedFit, modelFile, hfModel, effectiveDeviceMemoryBytes],
    );

    const free = useFreeStorage();
    const spaceLabel = useSpaceLabel();
    const fitsStorage =
      modelFile.canFitInStorage !== false &&
      canFitInStorage(fitAssessment.totalDownloadBytes, free ?? undefined);
    const verified = isVerifiedModel(
      hfModel.id,
      modelFile.rfilename,
      modelFile.lfs?.oid,
    );
    const willNotFit = fitAssessment.kind === 'will_not_fit';

    // Memoize to prevent unnecessary re-renders
    const isProjection = useMemo(
      () => isProjectionModel(modelFile.rfilename),
      [modelFile.rfilename],
    );
    const styles = useMemo(
      () => createStyles(theme, isProjection),
      [theme, isProjection],
    );
    const HF_YELLOW = '#FFD21E';

    const totalFileSize = getModelFileTotalSize(modelFile) ?? modelFile.size;
    // Check if we have all the necessary data, as some are fetched async, like size.
    const isModelInfoReady = Boolean(totalFileSize !== undefined);

    const convertedModel = useMemo(
      () => hfAsModel(hfModel, modelFile),
      [hfModel, modelFile],
    );

    const storeModel = modelStore.models.find(m => m.id === convertedModel.id);

    const isDownloading = storeModel
      ? modelStore.isDownloading(storeModel.id)
      : false;
    const downloadSpeed = storeModel?.downloadSpeed;

    const isBookmarked = computed(() =>
      modelStore.models.some(model => model.hfModelFile?.oid === modelFile.oid),
    ).get();

    const isDownloaded = computed(() =>
      modelStore.models.some(
        model => model.hfModelFile?.oid === modelFile.oid && model.isDownloaded,
      ),
    ).get();
    const downloadProgress =
      isDownloading || isDownloaded ? storeModel?.progress || 0 : 0;

    // Resolve projection model for memory check
    // Resolve projection model for memory check
    const projectionModelForCheck = useMemo(
      () => {
        if (
          convertedModel.supportsMultimodal &&
          convertedModel.defaultProjectionModel
        ) {
          return modelStore.models.find(
            m => m.id === convertedModel.defaultProjectionModel,
          );
        }
        return undefined;
      },
      // eslint-disable-next-line react-hooks/exhaustive-deps -- MobX observable tracked by observer()
      [convertedModel, modelStore.models],
    );

    // A split with a part of unknown size: `convertedModel.size` is only the
    // known parts, which would hide a low-memory warning. Check an estimate.
    const estimatedSize = estimateModelFileSize(modelFile);
    const memoryCheckModel = useMemo(
      () =>
        estimatedSize === undefined || estimatedSize === convertedModel.size
          ? convertedModel
          : {...convertedModel, size: estimatedSize},
      [convertedModel, estimatedSize],
    );

    const memoryCheck = useMemoryCheck(
      memoryCheckModel,
      projectionModelForCheck,
    );
    const {multimodalWarning} = memoryCheck;
    // No safe estimate (only the small last part has a size): the check above
    // saw too few bytes to clear the model, so keep the warning.
    const shortMemoryWarning =
      memoryCheck.shortMemoryWarning ||
      (isModelInfoReady && estimatedSize === undefined
        ? l10n.memory.shortWarning
        : '');

    const warnings = [
      willNotFit && {
        type: 'will_not_fit',
        icon: 'memory',
        message: t(
          l10n.models.modelFile.fit?.willNotFitDetail ||
            "Too large for this phone's memory ({{ram}}). {{reason}}",
          {
            ram: effectiveDeviceMemoryBytes
              ? formatBytes(effectiveDeviceMemoryBytes, 2)
              : '?',
            reason: fitAssessment.reason,
          },
        ),
        shortMessage: l10n.models.modelFile.fit?.willNotFit || 'Will not fit',
      },
      !verified && {
        type: 'not_verified',
        icon: 'information-outline',
        message: l10n.models.notVerified.body,
        shortMessage: l10n.models.notVerified.title,
      },
      !fitsStorage && {
        type: 'storage',
        icon: 'zip-disk',
        message: l10n.models.modelFile.warnings.storage.message,
        shortMessage: l10n.models.modelFile.warnings.storage.shortMessage,
      },
      !willNotFit &&
        shortMemoryWarning && {
          type: 'memory',
          icon: 'memory',
          message: l10n.models.modelFile.warnings.memory.message,
          shortMessage: shortMemoryWarning,
        },
      multimodalWarning && {
        type: 'multimodal',
        icon: 'alert-circle-outline',
        message: multimodalWarning,
        shortMessage: l10n.memory.shortWarning,
      },
      isLegacyQuantization(modelFile.rfilename) && {
        type: 'legacy',
        icon: 'alert-circle-outline',
        message: l10n.models.modelFile.warnings.legacy.message,
        shortMessage: l10n.models.modelFile.warnings.legacy.shortMessage,
      },
    ].filter((w): w is Warning => Boolean(w));

    const compactWarnings = warnings.filter(
      w => w.type !== 'will_not_fit' && w.type !== 'not_verified',
    );

    const handleBookmark = () => {
      if (!isBookmarked) {
        modelStore.addHFModel(hfModel, modelFile);
      }
    };

    const handleUnbookmark = () => {
      if (isBookmarked) {
        const model = modelStore.models.find(
          (m: Model) => m.hfModelFile?.oid === modelFile.oid,
        );
        if (model?.origin === ModelOrigin.PRESET) {
          Alert.alert(
            l10n.models.modelFile.alerts.cannotRemoveTitle,
            l10n.models.modelFile.alerts.modelPreset,
          );
        } else if (model?.isDownloaded) {
          Alert.alert(
            l10n.models.modelFile.alerts.cannotRemoveTitle,
            l10n.models.modelFile.alerts.downloadedFirst,
          );
        } else if (model) {
          Alert.alert(
            l10n.models.modelFile.alerts.removeTitle,
            l10n.models.modelFile.alerts.removeMessage,
            [
              {text: l10n.common.cancel, style: 'cancel'},
              {
                text: l10n.models.modelFile.buttons.remove,
                onPress: () => {
                  const removed = modelStore.removeModelFromList(model);
                  if (!removed) {
                    Alert.alert(
                      'Error',
                      l10n.models.modelFile.alerts.removeError,
                    );
                  }
                },
              },
            ],
          );
        }
      }
    };

    const toggleBookmark = () => {
      if (isBookmarked) {
        handleUnbookmark();
      } else {
        handleBookmark();
      }
    };

    const handleDownload = () => {
      if (willNotFit || !fitsStorage) {
        setShowWarning(true);
        return;
      }
      if (isDownloaded) {
        Alert.alert(
          l10n.models.modelFile.alerts.alreadyDownloadedTitle,
          l10n.models.modelFile.alerts.alreadyDownloadedMessage,
        );
      } else {
        // Direct download with default projection for all models
        // VisionDownloadSheet is only opened via the vision chip
        modelStore.downloadHFModel(hfModel, modelFile, {enableVision: true});
      }
    };

    const handleCancel = () => {
      if (storeModel && isDownloading) {
        modelStore.cancelDownload(storeModel.id);
      }
    };

    const handleDelete = () => {
      const model = modelStore.models.find(
        m => m.hfModelFile?.oid === modelFile.oid,
      );
      if (model?.isDownloaded) {
        Alert.alert(
          l10n.models.modelFile.alerts.deleteTitle,
          l10n.models.modelFile.alerts.deleteMessage,
          [
            {text: l10n.common.cancel, style: 'cancel'},
            {
              text: l10n.common.delete,
              onPress: async () => {
                await modelStore.deleteModel(model);
              },
            },
          ],
        );
      }
    };

    const downloadIcon = isDownloaded
      ? 'delete'
      : fitsStorage && !willNotFit
        ? 'download-outline'
        : 'download-off-outline';

    const fitVerdictLabel =
      optionalLargeLabel(modelFile.rfilename, fitAssessment) ??
      (fitAssessment.kind === 'fits'
        ? l10n.models.modelFile.fit?.fits || 'Fits'
        : fitAssessment.kind === 'fits_smaller_context'
          ? l10n.models.modelFile.fit?.fitsSmallerContext ||
            'Fits with a smaller context'
          : fitAssessment.kind === 'will_not_fit'
            ? l10n.models.modelFile.fit?.willNotFit || 'Will not fit'
            : null);

    const handleWarningPress = () => {
      setShowWarning(true);
    };

    const handleDismissWarning = () => {
      setShowWarning(false);
    };

    // Get enhanced size display for single, split, and vision models
    const getEnhancedSizeDisplay = () => {
      if (!totalFileSize) {
        return '';
      }

      // Check if this is a vision model
      const isVision = isVisionRepo(hfModel.siblings || []);
      const isProjModel = isProjectionModel(modelFile.rfilename);
      const isVisionLLM = isVision && !isProjModel;

      if (isVisionLLM) {
        const sizeBreakdown = getVisionModelSizeBreakdown(
          {...modelFile, size: totalFileSize},
          hfModel,
        );
        if (sizeBreakdown.hasProjection) {
          return `${formatBytes(sizeBreakdown.totalSize, 2, false, true)}`;
        }
      }

      return formatBytes(totalFileSize, 2, false, true);
    };

    return (
      <View
        style={styles.fileCardContainer}
        testID={`model-file-card-${modelFile.rfilename}`}>
        <LinearGradient
          colors={[theme.dark ? HF_YELLOW + '90' : HF_YELLOW, 'transparent']}
          locations={[1, 1]}
          start={{x: 0, y: 0}}
          end={{x: 1, y: 0}}
          style={[
            StyleSheet.absoluteFill,
            {width: `${downloadProgress}%`},
            styles.gradientBackground,
          ]}
        />
        <View style={styles.fileContent}>
          <View style={styles.header}>
            <View style={styles.fileInfo}>
              <Text
                variant="titleSmall"
                numberOfLines={1}
                ellipsizeMode="middle"
                style={styles.fileName}
                testID={`model-file-name-${modelFile.rfilename}`}>
                {modelFile.displayName ?? modelFile.rfilename}
              </Text>
              <View style={styles.metadataRow}>
                {isModelInfoReady && totalFileSize && (
                  <Text
                    variant="labelSmall"
                    style={styles.fileSize}
                    testID={`model-file-size-${modelFile.rfilename}`}>
                    {getEnhancedSizeDisplay()}
                  </Text>
                )}
                {modelFile.splitCount && modelFile.splitCount > 1 && (
                  <Text variant="labelSmall" style={styles.fileSize}>
                    {t(
                      l10n.models.modelFile.fit?.partsCount ||
                        '{{count}} parts',
                      {count: String(modelFile.splitCount)},
                    )}
                  </Text>
                )}
                {isModelInfoReady &&
                  effectiveDeviceMemoryBytes !== undefined &&
                  effectiveDeviceMemoryBytes > 0 && (
                    <Text variant="labelSmall" style={styles.fileSize}>
                      {t(
                        l10n.models.modelFile.fit?.phoneRamShort ||
                          '{{ram}} RAM',
                        {ram: formatBytes(effectiveDeviceMemoryBytes, 2)},
                      )}
                    </Text>
                  )}
                {isModelInfoReady && fitVerdictLabel && (
                  <Pressable
                    onPress={
                      fitAssessment.kind === 'will_not_fit'
                        ? handleWarningPress
                        : undefined
                    }
                    testID={`fit-verdict-${fitAssessment.kind}`}>
                    <View
                      style={[
                        styles.fitChip,
                        fitAssessment.kind === 'fits'
                          ? styles.fitChipFits
                          : fitAssessment.kind === 'fits_smaller_context'
                            ? styles.fitChipTight
                            : styles.fitChipWontFit,
                      ]}>
                      <Text
                        style={[
                          styles.fitChipText,
                          fitAssessment.kind === 'fits'
                            ? styles.fitChipFitsText
                            : fitAssessment.kind === 'fits_smaller_context'
                              ? styles.fitChipTightText
                              : styles.fitChipWontFitText,
                        ]}>
                        {fitVerdictLabel}
                      </Text>
                    </View>
                  </Pressable>
                )}
                {isModelInfoReady && compactWarnings.length > 0 && (
                  <Pressable onPress={handleWarningPress}>
                    <View style={styles.warningChip}>
                      <IconButton
                        icon={compactWarnings[0].icon}
                        iconColor={theme.colors.onErrorContainer}
                        size={12}
                        style={styles.warningIcon}
                      />
                      <Text style={styles.warningText}>
                        {compactWarnings.length > 1
                          ? t(l10n.models.modelFile.warnings.multiple, {
                              count: compactWarnings.length,
                            })
                          : compactWarnings[0].shortMessage}
                      </Text>
                    </View>
                  </Pressable>
                )}
                {Boolean(hfModel.gated) && (
                  <View style={styles.warningChip}>
                    <IconButton
                      icon="lock"
                      iconColor={theme.colors.primary}
                      size={12}
                      style={styles.warningIcon}
                    />
                    <Text style={styles.gatedText}>
                      {l10n.components.hfTokenSheet.gatedModelIndicator}
                    </Text>
                  </View>
                )}
              </View>

              {!isDownloaded && !isDownloading && (
                <>
                  {!verified && (
                    <Text variant="bodySmall">
                      {l10n.models.notVerified.title}.{' '}
                      {l10n.models.notVerified.body}
                    </Text>
                  )}
                  <Text variant="bodySmall">
                    {spaceLabel(fitAssessment.totalDownloadBytes, free)}
                  </Text>
                </>
              )}

              {/* Vision indicator chip for multimodal models */}
              {convertedModel.supportsMultimodal && (
                <View style={styles.visionChipContainer}>
                  <Chip
                    mode="flat"
                    compact
                    icon="eye"
                    style={styles.visionChip}
                    textStyle={styles.visionChipText}
                    onPress={() => setShowVisionSheet(true)}>
                    {isDownloaded
                      ? l10n.models.multimodal.visionControls.visionEnabled
                      : l10n.models.multimodal.visionControls
                          .includesVisionCapability}
                  </Chip>
                  <ChevronRightIcon
                    width={16}
                    height={16}
                    stroke={theme.colors.onSurfaceVariant}
                  />
                </View>
              )}

              {/* Download Speed */}
              {isDownloading && downloadSpeed && (
                <Text variant="bodySmall" style={styles.downloadSpeed}>
                  {t(l10n.models.modelFile.labels.downloadSpeed, {
                    speed: downloadSpeed,
                  })}
                </Text>
              )}
            </View>
            <View style={styles.fileActions}>
              <IconButton
                testID="bookmark-button"
                icon={isBookmarked ? 'bookmark' : 'bookmark-outline'}
                onPress={toggleBookmark}
                size={20}
                animated
              />
              {isDownloading ? (
                <IconButton
                  testID="cancel-button"
                  icon="close"
                  onPress={handleCancel}
                  size={20}
                  animated
                />
              ) : (
                <Tooltip
                  enterTouchDelay={50}
                  title={
                    isModelInfoReady && willNotFit
                      ? fitAssessment.reason
                      : isModelInfoReady && !fitsStorage
                        ? l10n.models.modelFile.warnings.storage.message
                        : ''
                  }>
                  <View>
                    <IconButton
                      testID="download-button"
                      accessibilityLabel="Download model"
                      icon={downloadIcon}
                      onPress={
                        isDownloaded
                          ? handleDelete
                          : isDownloading
                            ? handleCancel
                            : handleDownload
                      }
                      size={20}
                      animated
                      disabled={
                        !isModelInfoReady ||
                        (!isDownloaded && (!fitsStorage || willNotFit))
                      }
                    />
                  </View>
                </Tooltip>
              )}
            </View>
          </View>
        </View>
        <Portal>
          <Snackbar
            visible={showWarning}
            onDismiss={handleDismissWarning}
            duration={1000 + 2000 * warnings.length}
            style={styles.snackbarContainer}
            action={{
              label: l10n.common.dismiss,
              onPress: handleDismissWarning,
              labelStyle: {color: theme.colors.inverseSecondary},
            }}>
            <View style={styles.snackbarContent}>
              {warnings.map((warning, index) => (
                <Text key={warning.type} style={styles.snackbarText}>
                  {warnings.length > 1
                    ? `${index + 1}. ${warning.message}`
                    : warning.message}
                </Text>
              ))}
            </View>
          </Snackbar>
        </Portal>

        {/* Vision Download Options Sheet */}
        <VisionDownloadSheet
          isVisible={showVisionSheet}
          onClose={() => setShowVisionSheet(false)}
          hfModel={hfModel}
          modelFile={modelFile}
          convertedModel={convertedModel}
          deviceMemoryBytes={effectiveDeviceMemoryBytes}
        />
      </View>
    );
  },
);
