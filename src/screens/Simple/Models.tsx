import React, {useEffect, useRef, useState} from 'react';
import {
  ActivityIndicator,
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import {observer} from 'mobx-react';
import {useIsFocused} from '@react-navigation/native';
import Icon from 'react-native-vector-icons/MaterialCommunityIcons';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {
  useDownloadMemory,
  type DownloadMemory,
} from '../../hooks/useDownloadMemory';
import {modelStore} from '../../store';
import {L10nContext} from '../../utils';
import {
  useFreeStorage,
  useSpaceLabel,
} from '../../components/RecommendedModelsCard/downloadSpace';
import {VerifiedCatalog} from '../../components/RecommendedModelsCard/VerifiedCatalog';
import {evaluatePreDownloadFit} from '../../utils/preDownloadFit';
import {
  DEFAULT_RECOMMENDED_TIER,
  getVerifiedModelsForDevice,
  canFitInStorage,
  toRecommendedDownloadPair,
  type RecommendedModelTier,
} from '../../utils/recommendedModels';
import {MimirMark} from './Controls';
import {
  Action,
  LARGE_DISPLAY_WIDTH,
  MoveProgress,
  Progress,
  styles,
} from './Layout';
import {
  activate,
  download,
  fitFor,
  isReady,
  isRecommended,
  labelFor,
  matchesRecommended,
  onPhone,
  ramLabel,
  recommendedModels,
  sizeLabel,
  type RecommendedDownloadItem,
} from './library';
import {ModelLibrary} from './ModelLibrary';
import {useSimpleColors} from './theme';

const Failure = observer(() => {
  const c = useSimpleColors();
  const load = modelStore.modelLoadError;
  const transfer = modelStore.downloadError;
  if (!load && !transfer) {
    return null;
  }
  const message =
    load?.message ??
    (transfer?.code === 'storage'
      ? 'Free some space on your phone and try the download again.'
      : 'Download interrupted. Check your connection and try again.');
  return (
    <Text accessibilityRole="alert" style={[styles.meta, {color: c.text}]}>
      {message}
    </Text>
  );
});

const fitOfRecommended = (
  item: RecommendedDownloadItem,
  memory: DownloadMemory | undefined,
) =>
  evaluatePreDownloadFit(item.modelFile, item.hfModel, {
    ...memory,
    contextInitParams: modelStore.contextInitParams,
    includeVisionProjector: true,
  });

const RecommendedPicker = observer(
  ({
    compact,
    wide,
    large,
    memory,
  }: {
    compact: boolean;
    wide: boolean;
    large: boolean;
    memory?: DownloadMemory;
  }) => {
    const c = useSimpleColors();
    const free = useFreeStorage();
    const spaceLabel = useSpaceLabel();
    const unverified = React.useContext(L10nContext).models.notVerified;
    const [selectedTier, setSelectedTier] = useState<RecommendedModelTier>(
      DEFAULT_RECOMMENDED_TIER,
    );
    const [starting, setStarting] = useState(false);

    const verified = getVerifiedModelsForDevice(
      memory?.deviceMemoryBytes,
      free ?? undefined,
    );
    if (verified.models.length) {
      return (
        <VerifiedCatalog
          models={verified.models}
          recommended={verified.recommendedClass}
          ram={memory?.deviceMemoryBytes}
          free={free}
        />
      );
    }
    const visibleModels = recommendedModels.filter(
      item =>
        memory?.deviceMemoryBytes &&
        fitOfRecommended(item, memory).canOneTapDownload,
    );
    if (!memory) {
      return <ActivityIndicator color={c.accent} />;
    }
    if (visibleModels.length === 0) {
      return (
        <Text accessibilityRole="alert" style={[styles.meta, {color: c.text}]}>
          {memory.deviceMemoryBytes
            ? 'Close other apps and return to Mimir to check available memory again.'
            : 'Mimir could not check available memory — reopen Mimir to retry.'}
        </Text>
      );
    }
    const selectedItem =
      visibleModels.find(item => item.entry.tier === selectedTier) ??
      visibleModels[0];
    const selectedFit = fitOfRecommended(selectedItem, memory);
    const fitsStorage = canFitInStorage(
      selectedFit.totalDownloadBytes,
      free ?? undefined,
    );
    const activeJob = modelStore.activeDownloads.find(d =>
      isRecommended(d.model),
    );
    const activeItem = activeJob
      ? recommendedModels.find(item =>
          matchesRecommended(activeJob.model, item),
        )
      : undefined;

    const begin = async () => {
      if (starting || activeJob || !fitsStorage) {
        return;
      }
      setStarting(true);
      try {
        const {hfModel, modelFile} = toRecommendedDownloadPair(
          selectedItem.entry,
          free ?? undefined,
        );
        await download(hfModel, modelFile);
      } finally {
        setStarting(false);
      }
    };

    return (
      <View
        testID="recommended-picker"
        style={[
          local.pickerGroup,
          compact && local.pickerGroupCompact,
          wide && local.pickerGroupWide,
          wide && {borderColor: c.border},
        ]}>
        <View
          style={[
            local.optionList,
            compact && local.optionListCompact,
            wide && local.optionRowWide,
            large && local.optionRowLarge,
          ]}>
          {visibleModels.map(item => {
            const fit = fitOfRecommended(item, memory);
            const selected = item.entry.tier === selectedItem.entry.tier;
            return (
              <Pressable
                key={item.entry.id}
                testID={`recommended-option-${item.entry.tier}`}
                accessibilityRole="radio"
                accessibilityState={{
                  selected,
                  disabled: Boolean(activeJob) || starting,
                }}
                disabled={Boolean(activeJob) || starting}
                onPress={() => setSelectedTier(item.entry.tier)}
                style={({pressed}) => [
                  styles.panel,
                  local.optionCard,
                  compact && local.optionCardCompact,
                  wide && local.optionCardWide,
                  {
                    backgroundColor: c.surface,
                    borderColor: selected ? c.accent : c.raised,
                  },
                  pressed && styles.pressed,
                ]}>
                <View
                  style={[local.optionHeader, wide && local.optionHeaderWide]}>
                  <Text
                    style={[
                      styles.body,
                      local.optionTitle,
                      compact && local.optionTitleCompact,
                      {color: c.text},
                    ]}>
                    {item.entry.tierLabel} · {item.entry.displayName}
                  </Text>
                  <View
                    style={[
                      local.radioOuter,
                      {borderColor: selected ? c.accent : c.muted},
                    ]}>
                    {selected && (
                      <View
                        style={[local.radioInner, {backgroundColor: c.accent}]}
                      />
                    )}
                  </View>
                </View>
                <Text style={[styles.meta, {color: c.muted}]}>
                  {sizeLabel(fit.weightsBytes)} ·{' '}
                  {ramLabel(item.entry.minRamGb)} ·{' '}
                  <Text style={[local.verdict, {color: c.accent}]}>
                    {fit.kind === 'fits' ? 'Fits in memory' : fit.reason}
                  </Text>
                </Text>
                <Text style={[styles.meta, {color: c.muted}]}>
                  {item.entry.summary}
                </Text>
              </Pressable>
            );
          })}
        </View>
        {!selectedFit.canOneTapDownload && !activeJob && (
          <Text style={[styles.meta, {color: c.muted}]}>
            {selectedFit.reason}
          </Text>
        )}
        {activeJob ? (
          <View style={[styles.panel, {backgroundColor: c.surface}]}>
            <Progress
              label={`Downloading ${activeItem?.entry.displayName ?? labelFor(activeJob.model)}`}
              value={activeJob.progress}
            />
          </View>
        ) : (
          <View
            testID="download-actions"
            style={wide ? local.ctaWide : local.ctaPhone}>
            <View style={[local.ctaFacts, wide && styles.grow]}>
              <View
                testID="unverified-badge"
                style={[local.unverified, {borderColor: c.muted}]}>
                <Icon
                  name="alert-circle-outline"
                  size={18}
                  color={c.text}
                  accessible={false}
                />
                <Text
                  style={[styles.meta, local.unverifiedLabel, {color: c.text}]}>
                  {unverified.title}
                </Text>
              </View>
              <Text style={[styles.meta, {color: c.muted}]}>
                {spaceLabel(selectedFit.totalDownloadBytes, free)}
              </Text>
            </View>
            <Action
              primary
              label={starting ? 'Starting download…' : 'Download and start'}
              testID="download-and-start"
              disabled={
                starting ||
                !fitsStorage ||
                !selectedFit.canOneTapDownload ||
                modelStore.modelFolder.busy ||
                modelStore.isGenerationBusy
              }
              onPress={begin}
            />
          </View>
        )}
      </View>
    );
  },
);

export const StartModel = observer(() => {
  const c = useSimpleColors();
  const focused = useIsFocused();
  const edges = useSafeAreaInsets();
  const {width, height} = useWindowDimensions();
  const compact = height < 820;
  const wide = width >= 900;
  const large = width >= LARGE_DISPLAY_WIDTH;
  const models = onPhone();
  const memory = useDownloadMemory();
  const eligible = models.filter(m => {
    if (!memory?.deviceMemoryBytes || !isReady(m)) {
      return false;
    }
    const fit = fitFor(m, memory);
    return fit.kind !== 'unknown' && fit.canOneTapDownload;
  });
  const preferred =
    eligible.find(m => m.id === modelStore.lastUsedModelId) ??
    eligible.find(isRecommended) ??
    eligible[0];
  const waiting =
    modelStore.libraryReady === false || modelStore.modelFolder.busy;
  const loading = modelStore.isContextLoading;
  const attempted = useRef<string | undefined>(undefined);
  const error = modelStore.modelLoadError;
  const busy = modelStore.isGenerationBusy;
  const crashed = modelStore.lastLoadCrash;
  useEffect(() => {
    if (
      focused &&
      preferred &&
      !loading &&
      !waiting &&
      !busy &&
      !error &&
      !crashed &&
      attempted.current !== preferred.id
    ) {
      attempted.current = preferred.id;
      activate(preferred);
    }
  }, [preferred, focused, waiting, loading, busy, error, crashed]);
  const job = modelStore.activeDownloads[0];
  return (
    <ScrollView
      scrollsChildToFocus={false}
      contentContainerStyle={[
        local.setup,
        compact && local.setupCompact,
        {paddingBottom: Math.max(compact ? 14 : 20, edges.bottom + 12)},
      ]}
      testID="model-start">
      <View
        style={[
          local.startColumn,
          compact && local.startColumnCompact,
          wide && local.startColumnWide,
          large && local.startColumnLarge,
        ]}>
        <MimirMark size={compact ? 44 : 64} />
        <Text
          accessibilityRole="header"
          style={[styles.heading, {color: c.text}]}>
          {waiting
            ? 'Checking models…'
            : loading
              ? 'Loading model…'
              : preferred
                ? labelFor(preferred)
                : 'Welcome to Mimir'}
        </Text>
        <View style={[local.stretch, compact && local.stretchCompact]}>
          {waiting ? (
            <MoveProgress />
          ) : loading ? (
            <ActivityIndicator color={c.accent} />
          ) : preferred ? (
            <Action
              primary
              label="Start chat"
              onPress={() => activate(preferred)}
            />
          ) : job && !isRecommended(job.model) ? (
            <Progress label={labelFor(job.model)} value={job.progress} />
          ) : (
            <>
              <Text style={[styles.meta, local.intro, {color: c.muted}]}>
                Download a model to chat offline.
              </Text>
              <RecommendedPicker
                compact={compact}
                wide={wide}
                large={large}
                memory={memory}
              />
            </>
          )}
          <Failure />
        </View>
      </View>
    </ScrollView>
  );
});

export const SimpleModels = observer(() => {
  const memory = useDownloadMemory();
  const focused = useIsFocused();
  const ready = modelStore.libraryReady;
  useEffect(() => {
    if (!focused || !ready) return;
    const refresh = () =>
      modelStore.rescanModelFolder({importForeign: 'models'}).catch(() => {
        // A busy or unavailable folder retains the current library.
      });
    refresh();
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') refresh();
    });
    return () => listener.remove();
  }, [focused, ready]);
  return (
    <ModelLibrary memory={memory}>
      <Failure />
    </ModelLibrary>
  );
});

const local = StyleSheet.create({
  setup: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 16,
  },
  setupCompact: {paddingTop: 8},
  startColumn: {gap: 14, width: '100%', maxWidth: 460, alignItems: 'center'},
  startColumnCompact: {gap: 8},
  startColumnWide: {maxWidth: 760},
  startColumnLarge: {maxWidth: 1040},
  stretch: {width: '100%', gap: 14},
  stretchCompact: {gap: 8},
  intro: {textAlign: 'center', paddingHorizontal: 12},
  pickerGroup: {gap: 14},
  pickerGroupCompact: {gap: 8},
  pickerGroupWide: {borderWidth: 1, borderRadius: 16, padding: 16},
  optionList: {gap: 12},
  optionListCompact: {gap: 8},
  optionRowWide: {flexDirection: 'row', justifyContent: 'center', gap: 14},
  optionRowLarge: {alignItems: 'flex-start'},
  optionCard: {borderWidth: 1.5},
  optionCardCompact: {gap: 3, paddingVertical: 9, paddingHorizontal: 14},
  optionCardWide: {flex: 1, maxWidth: 460, justifyContent: 'space-between'},
  optionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  optionHeaderWide: {minHeight: 48},
  optionTitle: {flexShrink: 1},
  optionTitleCompact: {fontSize: 16, lineHeight: 22},
  ctaPhone: {gap: 8, marginTop: 6},
  ctaWide: {
    width: '100%',
    maxWidth: 460,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 16,
  },
  ctaFacts: {gap: 8},
  unverified: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  unverifiedLabel: {flexShrink: 1, fontWeight: '600'},
  radioOuter: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioInner: {width: 10, height: 10, borderRadius: 5},
  verdict: {fontWeight: '600'},
});
