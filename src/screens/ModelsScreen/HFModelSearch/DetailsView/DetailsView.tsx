import React, {useContext, useEffect, useMemo, useRef, useState} from 'react';
import {View} from 'react-native';

import {Text, Chip, Tooltip} from 'react-native-paper';
import {BottomSheetFlatList} from '@gorhom/bottom-sheet';

import {ModelTypeTag, Sheet} from '../../../../components';

import {hfRequestUrl, hfTokenFor, urls} from '../../../../config';
import {useTheme} from '../../../../hooks';
import {hfStore, modelStore} from '../../../../store';
import {readTotalMemory} from '../../../../services/memory';
import {t} from '../../../../locales';

import {createStyles} from './styles';
import {ModelFileCard} from './ModelFileCard';

import {
  GGUFFileRole,
  GGUFMetadata,
  HuggingFaceModel,
  ModelFile,
} from '../../../../utils/types';
import {
  extractHFModelTitle,
  formatBytes,
  formatNumber,
  L10nContext,
  timeAgo,
  isVisionRepo,
  getLLMFiles,
  getAddonFiles,
  probeRemoteMTPCapability,
  probeRemoteGGUFClassification,
  sortModelFilesByFit,
  PreDownloadFitAssessment,
  hfUserAgent,
} from '../../../../utils';

interface DetailsViewProps {
  hfModel: HuggingFaceModel;
}

type ProbedFileMap = Record<
  string,
  {role: GGUFFileRole; metadata?: Partial<GGUFMetadata>}
>;

// Cap remote header probes per repo open so large quantization repos stay fast.
const MAX_REMOTE_PROBES = 8;

export const DetailsView = ({hfModel}: DetailsViewProps) => {
  const theme = useTheme();
  const styles = createStyles(theme);
  const l10n = useContext(L10nContext);

  const [deviceMemoryBytes, setDeviceMemoryBytes] = useState<
    number | undefined
  >(undefined);
  const [probedFiles, setProbedFiles] = useState<ProbedFileMap>({});
  const [isMTP, setIsMTP] = useState(false);
  const prevModelIdRef = useRef(hfModel.id);

  // Read total device RAM once so every file card can display its size next to
  // the phone's memory and rank entries that fit first.
  useEffect(() => {
    let cancelled = false;
    readTotalMemory().then(read => {
      if (!cancelled && read.state === 'read' && read.bytes > 0) {
        setDeviceMemoryBytes(read.bytes);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Reset probe state only when switching to a different HF repository.
  useEffect(() => {
    if (prevModelIdRef.current !== hfModel.id) {
      prevModelIdRef.current = hfModel.id;
      setProbedFiles(prev => (Object.keys(prev).length === 0 ? prev : {}));
    }
  }, [hfModel.id]);

  // Apply header-derived classifications (metadata FIRST, filename SECOND).
  const enrichedSiblings = useMemo(() => {
    return (hfModel.siblings || []).map(file => {
      const probed = probedFiles[file.rfilename];
      if (!probed) {
        return file;
      }
      return {
        ...file,
        ggufRole: probed.role,
        ggufMetadata: probed.metadata ?? file.ggufMetadata,
      };
    });
  }, [hfModel.siblings, probedFiles]);

  const enrichedHfModel = useMemo(
    () => ({...hfModel, siblings: enrichedSiblings}),
    [hfModel, enrichedSiblings],
  );

  const isVision = isVisionRepo(enrichedSiblings);
  const llmFiles = useMemo(
    () => getLLMFiles(enrichedSiblings),
    [enrichedSiblings],
  );
  const addons = useMemo(
    () => getAddonFiles(enrichedSiblings),
    [enrichedSiblings],
  );
  const allAddons = useMemo(
    () => [
      ...addons.projectors.map(file => ({
        file,
        roleLabel: l10n.models.details.addonRoleProjector || 'Image projector',
      })),
      ...addons.drafts.map(file => ({
        file,
        roleLabel: l10n.models.details.addonRoleDraft || 'Speed-up draft',
      })),
      ...addons.helpers.map(file => ({
        file,
        roleLabel: l10n.models.details.addonRoleHelper || 'Model helper',
      })),
    ],
    [addons, l10n.models.details],
  );

  // Sort standalone chat entries so models that fit always come first.
  const rankedChatFiles = useMemo(
    () =>
      sortModelFilesByFit(llmFiles, enrichedHfModel, {
        deviceMemoryBytes,
        contextInitParams: modelStore.contextInitParams,
      }),
    [llmFiles, enrichedHfModel, deviceMemoryBytes],
  );

  // Probe GGUF metadata headers over HTTP Range requests (primary signal) so
  // helper files without obvious names are still detected by their GGUF header.
  useEffect(() => {
    const rawSiblings = hfModel.siblings || [];
    if (rawSiblings.length === 0) {
      return;
    }
    let cancelled = false;
    const candidates = rawSiblings
      .filter(s => !s.ggufRole && !probedFiles[s.rfilename])
      .slice(0, MAX_REMOTE_PROBES);

    if (candidates.length === 0) {
      return;
    }

    const authToken = hfStore.shouldUseToken ? hfStore.hfToken : null;

    (async () => {
      try {
        const updates: ProbedFileMap = {};
        for (const sibling of candidates) {
          if (cancelled) {
            return;
          }
          const rawUrl =
            sibling.url ||
            urls.modelDownloadFile(hfModel.id, sibling.rfilename);
          const requestUrl = hfRequestUrl(rawUrl);
          const headers: Record<string, string> = {'User-Agent': hfUserAgent()};
          const token = hfTokenFor(requestUrl, authToken);
          if (token) {
            headers.Authorization = `Bearer ${token}`;
          }
          const probed = await probeRemoteGGUFClassification(requestUrl, {
            filename: sibling.rfilename,
            headers,
          });
          if (cancelled) {
            return;
          }
          if (probed) {
            updates[sibling.rfilename] = {
              role: probed.classification.role,
              metadata: probed.metadata,
            };
          }
        }
        if (!cancelled && Object.keys(updates).length > 0) {
          setProbedFiles(prev => ({...prev, ...updates}));
        }
      } catch (err) {
        console.warn('[DetailsView] remote GGUF header probe failed:', err);
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hfModel.id, hfModel.siblings?.length]);

  useEffect(() => {
    // A new model must not wear the previous model's badge while its own
    // probe is in flight.
    setIsMTP(false);
    const firstLLM = llmFiles[0];
    if (!firstLLM) {
      return;
    }
    let cancelled = false;
    const ggufUrl = urls.modelDownloadFile(hfModel.id, firstLLM.rfilename);
    // A probe that could not run stays silent rather than claiming a capability.
    probeRemoteMTPCapability(ggufUrl).then(capability => {
      if (!cancelled) {
        setIsMTP(capability === 'capable');
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hfModel.id]);

  const renderItem = ({
    item,
  }: {
    item: {file: ModelFile; fit: PreDownloadFitAssessment};
  }) => (
    <ModelFileCard
      key={item.file.rfilename}
      modelFile={item.file}
      hfModel={enrichedHfModel}
      preDownloadFit={item.fit}
      deviceMemoryBytes={deviceMemoryBytes}
    />
  );

  const renderAddonsFooter = () => {
    if (allAddons.length === 0) {
      return null;
    }
    return (
      <View style={styles.addonsSection} testID="repo-addons-section">
        <Text variant="titleSmall" style={styles.addonsTitle}>
          {l10n.models.details.addonsTitle ||
            'Add-ons for this model (not standalone)'}
        </Text>
        <Text variant="bodySmall" style={styles.addonsDescription}>
          {l10n.models.details.addonsDescription ||
            'These helper files pair with a full chat model and cannot chat on their own.'}
        </Text>
        {allAddons.map(({file, roleLabel}) => (
          <View
            key={file.rfilename}
            style={styles.addonRow}
            testID={`repo-addon-item-${file.rfilename}`}>
            <Text
              variant="bodySmall"
              numberOfLines={1}
              ellipsizeMode="middle"
              style={styles.addonName}>
              {file.rfilename}
            </Text>
            <Text variant="labelSmall" style={styles.addonMeta}>
              {roleLabel}
              {file.size ? ` · ${formatBytes(file.size, 2, false, true)}` : ''}
            </Text>
          </View>
        ))}
      </View>
    );
  };

  const renderEmptyChatFiles = () => (
    <View style={styles.emptyModelsBox} testID="no-standalone-models-notice">
      <Text variant="bodyMedium" style={styles.emptyModelsText}>
        {l10n.models.details.noStandaloneModels ||
          'No standalone chat models found in this repository.'}
      </Text>
    </View>
  );

  return (
    <View style={styles.content}>
      <View style={styles.header}>
        <View style={styles.authorRow}>
          <Text variant="headlineSmall" style={styles.modelAuthor}>
            {hfModel.author}
          </Text>
          {isVision && (
            <ModelTypeTag
              type="vision"
              label={l10n.models?.vision || 'Vision'}
              size="medium"
            />
          )}
          {isMTP && (
            <Chip
              icon="rocket-launch-outline"
              compact
              style={styles.stat}
              textStyle={styles.statText}
              mode="outlined"
              testID="mtp-capability-badge">
              {l10n.models.modelCapabilities.mtp}
            </Chip>
          )}
        </View>
        <View style={styles.titleContainer}>
          <Tooltip title={hfModel.id}>
            <Text
              ellipsizeMode="middle"
              numberOfLines={1}
              variant="headlineSmall"
              style={styles.modelTitle}>
              {extractHFModelTitle(hfModel.id)}
            </Text>
          </Tooltip>
        </View>
        <View style={styles.modelStats}>
          <Chip
            icon="clock"
            compact
            style={styles.stat}
            textStyle={styles.statText}
            mode="outlined">
            {timeAgo(hfModel.lastModified, l10n, 'long')}
          </Chip>
          <Chip
            icon="download"
            compact
            style={styles.stat}
            textStyle={styles.statText}
            mode="outlined">
            {formatNumber(hfModel.downloads, 0)}
          </Chip>
          <Chip
            icon="heart"
            compact
            style={styles.stat}
            textStyle={styles.statText}
            mode="outlined">
            {formatNumber(hfModel.likes, 0)}
          </Chip>
          {hfModel.trendingScore > 20 && (
            <Chip
              icon="trending-up"
              style={styles.stat}
              compact
              mode="outlined">
              🔥
            </Chip>
          )}
        </View>
        <View style={styles.sectionHeaderRow}>
          <Text variant="titleLarge" style={styles.sectionTitle}>
            {l10n.models.details.title}
          </Text>
          {deviceMemoryBytes !== undefined && deviceMemoryBytes > 0 && (
            <Text
              variant="labelMedium"
              style={styles.phoneMemoryLabel}
              testID="details-phone-memory">
              {t(l10n.models.details.phoneMemory || 'Phone RAM: {{memory}}', {
                memory: formatBytes(deviceMemoryBytes, 2),
              })}
            </Text>
          )}
        </View>
      </View>
      <BottomSheetFlatList
        data={rankedChatFiles}
        keyExtractor={(item: {
          file: ModelFile;
          fit: PreDownloadFitAssessment;
        }) => item.file.rfilename}
        renderItem={renderItem}
        ListEmptyComponent={renderEmptyChatFiles()}
        ListFooterComponent={renderAddonsFooter() ?? undefined}
        renderScrollComponent={props => <Sheet.ScrollView {...props} />}
        contentContainerStyle={styles.list}
      />
    </View>
  );
};
