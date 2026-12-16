import React, {useEffect, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import {observer} from 'mobx-react';
import {
  useIsFocused,
  useNavigation,
  type ParamListBase,
} from '@react-navigation/native';
import type {DrawerNavigationProp} from '@react-navigation/drawer';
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
import {ROUTES} from '../../utils/navigationConstants';
import {
  DEFAULT_RECOMMENDED_TIER,
  getVerifiedModelsForDevice,
  canFitInStorage,
  toRecommendedDownloadPair,
  optionalLargeLabel,
  type RecommendedModelTier,
} from '../../utils/recommendedModels';
import type {Model} from '../../utils/types';
import {IconAction, MimirMark} from './Controls';
import {Action, Folder, MoveProgress, Page, Progress, styles} from './Layout';
import {
  activate,
  download,
  fitFor,
  fitLabel,
  isRecommended,
  labelFor,
  matchesRecommended,
  onPhone,
  ramLabel,
  recommendedModels,
  sizeLabel,
  type RecommendedDownloadItem,
} from './library';
import {ModelSearch} from './ModelSearch';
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
    includeVisionProjector: false,
  });

const RecommendedPicker = observer(
  ({
    compact,
    wide,
    memory,
  }: {
    compact: boolean;
    wide: boolean;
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
      selectedItem.entry.sizeBytes,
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
      <View style={[local.pickerGroup, compact && local.pickerGroupCompact]}>
        <View
          style={[
            local.optionList,
            compact && local.optionListCompact,
            wide && local.optionRowWide,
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
          <View style={wide ? local.ctaWide : local.ctaPhone}>
            <Text style={[styles.meta, {color: c.muted}]}>
              {unverified.title}
              {'\n'}
              {spaceLabel(selectedItem.entry.sizeBytes, free)}
            </Text>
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

const RecommendedCard = observer(
  ({
    item,
    memory,
    hasLocalModels,
    free,
    wide,
  }: {
    item: RecommendedDownloadItem;
    memory?: DownloadMemory;
    hasLocalModels: boolean;
    free?: number | null;
    wide: boolean;
  }) => {
    const c = useSimpleColors();
    const nav = useNavigation<DrawerNavigationProp<ParamListBase>>();
    const [starting, setStarting] = useState(false);
    const fit = fitOfRecommended(item, memory);
    const spaceLabel = useSpaceLabel();
    const unverified = React.useContext(L10nContext).models.notVerified;
    const job = modelStore.activeDownloads.find(d =>
      matchesRecommended(d.model, item),
    );
    const isDefault = item.entry.tier === DEFAULT_RECOMMENDED_TIER;
    const emphasized = isDefault && !hasLocalModels;
    const fitsStorage = canFitInStorage(
      item.entry.sizeBytes,
      free ?? undefined,
    );

    const begin = async () => {
      if (starting || job || !fitsStorage) {
        return;
      }
      setStarting(true);
      try {
        const {hfModel, modelFile} = toRecommendedDownloadPair(
          item.entry,
          free ?? undefined,
        );
        await download(hfModel, modelFile);
        if (!hasLocalModels) {
          nav.navigate(ROUTES.CHAT);
        }
      } finally {
        setStarting(false);
      }
    };

    const action = job ? (
      <Progress label="Downloading" value={job.progress} />
    ) : (
      <Action
        primary={emphasized}
        label={
          starting
            ? 'Starting download…'
            : spaceLabel(item.entry.sizeBytes, free)
        }
        testID={`recommended-download-${item.entry.tier}`}
        disabled={
          starting ||
          !fit.canOneTapDownload ||
          !fitsStorage ||
          modelStore.modelFolder.busy ||
          modelStore.isGenerationBusy
        }
        onPress={begin}
      />
    );

    return (
      <View
        testID={`recommended-card-${item.entry.tier}`}
        style={[
          styles.panel,
          local.optionCard,
          wide && !job && local.cardRowWide,
          {
            backgroundColor: c.surface,
            borderColor: emphasized ? c.accent : c.raised,
          },
        ]}>
        <View style={wide && !job ? local.cardTextWide : local.cardText}>
          <View style={local.cardTitleRow}>
            <Text style={[styles.body, local.optionTitle, {color: c.text}]}>
              {item.entry.tierLabel} · {item.entry.displayName}
            </Text>
            {emphasized && (
              <View
                style={[
                  local.defaultBadge,
                  {backgroundColor: c.raised, borderColor: c.accent},
                ]}>
                <Text style={[local.defaultBadgeText, {color: c.accent}]}>
                  Default
                </Text>
              </View>
            )}
          </View>
          <Text style={[styles.meta, {color: c.muted}]}>
            {sizeLabel(fit.weightsBytes)} · {ramLabel(item.entry.minRamGb)} ·{' '}
            <Text style={[local.verdict, {color: c.accent}]}>
              {fit.kind === 'fits' ? 'Fits in memory' : fit.reason}
            </Text>
          </Text>
          <Text style={[styles.meta, {color: c.muted}]}>
            {item.entry.summary}
          </Text>
          <Text style={[styles.meta, {color: c.muted}]}>
            {unverified.title}
          </Text>
        </View>
        <View style={wide && !job ? local.cardActionWide : undefined}>
          {action}
        </View>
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
  const models = onPhone();
  const memory = useDownloadMemory();
  const eligible = models.filter(m => {
    if (!memory?.deviceMemoryBytes) {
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

const LocalRow = observer(
  ({model, memory}: {model: Model; memory?: DownloadMemory}) => {
    const c = useSimpleColors();
    const nav = useNavigation<DrawerNavigationProp<ParamListBase>>();
    const selected =
      modelStore.activeModelId === model.id && Boolean(modelStore.engine);
    const locked =
      modelStore.isGenerationBusy ||
      modelStore.isContextLoading ||
      modelStore.modelFolder.busy;
    const fit = fitFor(model, memory);
    const name = labelFor(model);
    const remove = () =>
      Alert.alert(`Delete ${name}?`, 'Your chats will stay on this phone.', [
        {text: 'Cancel', style: 'cancel'},
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            try {
              await modelStore.deleteModel(model);
            } catch {
              Alert.alert(
                'Could not delete the model',
                'Close the chat and try again.',
              );
            }
          },
        },
      ]);
    return (
      <View style={[styles.panel, styles.row, {backgroundColor: c.surface}]}>
        <Pressable
          style={styles.grow}
          accessibilityRole="button"
          accessibilityState={{selected, disabled: locked}}
          disabled={locked}
          onPress={async () => {
            if (selected || (await activate(model))) {
              nav.navigate(ROUTES.CHAT);
            }
          }}>
          <Text style={[styles.body, {color: selected ? c.accent : c.text}]}>
            {name}
          </Text>
          <Text style={[styles.meta, {color: c.muted}]}>
            {sizeLabel(model.size)} ·{' '}
            <Text style={[local.verdict, {color: c.accent}]}>
              {optionalLargeLabel(model.filename, fit) ?? fitLabel(fit.kind)}
            </Text>
            {selected
              ? ' · In use'
              : modelStore.loadingModel?.id === model.id
                ? ' · Loading…'
                : ''}
          </Text>
        </Pressable>
        <IconAction
          label={`Delete ${name}`}
          name="trash-can-outline"
          disabled={locked}
          onPress={remove}
        />
      </View>
    );
  },
);

export const SimpleModels = observer(() => {
  const c = useSimpleColors();
  const free = useFreeStorage();
  const memory = useDownloadMemory();
  const {width} = useWindowDimensions();
  const models = onPhone();
  const verified = getVerifiedModelsForDevice(
    memory?.deviceMemoryBytes,
    free ?? undefined,
  );
  const remainingRecommended = recommendedModels.filter(
    item =>
      memory?.deviceMemoryBytes &&
      !models.some(m => matchesRecommended(m, item)) &&
      fitOfRecommended(item, memory).canOneTapDownload,
  );
  return (
    <Page title="Models" maxWidth={1000}>
      <View style={local.group}>
        <Text accessibilityRole="header" style={[styles.body, {color: c.text}]}>
          {width >= 900 ? 'On this device' : 'On this phone'}
        </Text>
        {models.length === 0 && (
          <Text style={[styles.meta, {color: c.muted}]}>
            No downloaded models yet.
          </Text>
        )}
        {models.map(m => (
          <LocalRow key={m.id} model={m} memory={memory} />
        ))}
        <Failure />
      </View>
      {verified.models.length > 0 && (
        <VerifiedCatalog
          models={verified.models}
          recommended={verified.recommendedClass}
          ram={memory?.deviceMemoryBytes}
          free={free}
        />
      )}
      {verified.models.length === 0 && remainingRecommended.length > 0 && (
        <View style={local.group}>
          <Text
            accessibilityRole="header"
            style={[styles.body, {color: c.text}]}>
            {width >= 900
              ? 'Recommended for this device'
              : 'Recommended for this phone'}
          </Text>
          {remainingRecommended.map(item => (
            <RecommendedCard
              key={item.entry.id}
              item={item}
              memory={memory}
              free={free}
              hasLocalModels={models.length > 0}
              wide={width >= 900}
            />
          ))}
        </View>
      )}
      <ModelSearch memory={memory?.deviceMemoryBytes} free={free} />
      <Folder />
    </Page>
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
  stretch: {width: '100%', gap: 14},
  stretchCompact: {gap: 8},
  intro: {textAlign: 'center', paddingHorizontal: 12},
  group: {gap: 10},
  pickerGroup: {gap: 14},
  pickerGroupCompact: {gap: 8},
  optionList: {gap: 12},
  optionListCompact: {gap: 8},
  optionRowWide: {flexDirection: 'row', justifyContent: 'center', gap: 14},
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
  ctaWide: {width: '100%', maxWidth: 460, alignSelf: 'center', gap: 8},
  cardRowWide: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 16,
  },
  cardTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  defaultBadge: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  defaultBadgeText: {fontSize: 12, lineHeight: 16, fontWeight: '600'},
  cardText: {gap: 3},
  cardTextWide: {flex: 1, gap: 4},
  cardActionWide: {minWidth: 140},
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
