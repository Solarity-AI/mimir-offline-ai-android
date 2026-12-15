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
import {modelStore} from '../../store';
import {evaluatePreDownloadFit} from '../../utils/preDownloadFit';
import {ROUTES} from '../../utils/navigationConstants';
import type {Model} from '../../utils/types';
import {IconAction, MimirMark} from './Controls';
import {
  Action,
  Folder,
  MoveProgress,
  Page,
  Progress,
  styles,
  useMemory,
} from './Layout';
import {
  activate,
  download,
  fitFor,
  fitLabel,
  gemma,
  isGemma,
  labelFor,
  onPhone,
  sizeLabel,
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

const Recommended = observer(({start}: {start: boolean}) => {
  const c = useSimpleColors();
  const memory = useMemory();
  const [starting, setStarting] = useState(false);
  const nav = useNavigation<DrawerNavigationProp<ParamListBase>>();
  const {hfModel, modelFile} = gemma;
  const fit = evaluatePreDownloadFit(modelFile, hfModel, {
    deviceMemoryBytes: memory,
    contextInitParams: modelStore.contextInitParams,
    includeVisionProjector: false,
  });
  const job = modelStore.activeDownloads.find(d => isGemma(d.model));
  const begin = async () => {
    if (starting || job) {
      return;
    }
    setStarting(true);
    try {
      await download(hfModel, modelFile);
      if (!start) {
        nav.navigate(ROUTES.CHAT);
      }
    } finally {
      setStarting(false);
    }
  };
  return (
    <View style={[styles.panel, {backgroundColor: c.surface}]}>
      <Text style={[styles.body, {color: c.text}]}>Gemma 3 1B</Text>
      <Text style={[styles.meta, {color: c.muted}]}>
        {sizeLabel(fit.weightsBytes)} ·{' '}
        <Text style={[local.verdict, {color: c.accent}]}>
          {fitLabel(fit.kind)}
        </Text>
      </Text>
      {job ? (
        <Progress label="Downloading" value={job.progress} />
      ) : (
        <Action
          primary
          label={starting ? 'Starting download…' : 'Download and start'}
          testID="download-and-start"
          disabled={
            starting ||
            !fit.canOneTapDownload ||
            modelStore.modelFolder.busy ||
            modelStore.isGenerationBusy
          }
          onPress={begin}
        />
      )}
    </View>
  );
});

export const StartModel = observer(() => {
  const c = useSimpleColors();
  const focused = useIsFocused();
  const {width} = useWindowDimensions();
  const models = onPhone();
  const preferred =
    models.find(m => m.id === modelStore.lastUsedModelId) ??
    models.find(isGemma) ??
    models[0];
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
    <ScrollView contentContainerStyle={local.setup} testID="model-start">
      <View style={local.startColumn}>
        <MimirMark size={64} />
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
        <View style={local.stretch}>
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
          ) : job && !isGemma(job.model) ? (
            <Progress label={labelFor(job.model)} value={job.progress} />
          ) : (
            <>
              <Text style={[styles.meta, local.intro, {color: c.muted}]}>
                {width >= 900
                  ? 'Download a model to chat offline on this device.'
                  : 'Download a model to chat offline on this phone.'}
              </Text>
              <Recommended start />
            </>
          )}
          <Failure />
        </View>
      </View>
    </ScrollView>
  );
});

const LocalRow = observer(
  ({model, memory}: {model: Model; memory?: number}) => {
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
              {fitLabel(fit.kind)}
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
  const memory = useMemory();
  const {width} = useWindowDimensions();
  const models = onPhone();
  return (
    <Page title="Models">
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
      {!models.some(isGemma) && (
        <View style={local.group}>
          <Text
            accessibilityRole="header"
            style={[styles.body, {color: c.text}]}>
            {width >= 900
              ? 'Recommended for this device'
              : 'Recommended for this phone'}
          </Text>
          <Recommended start={false} />
        </View>
      )}
      <ModelSearch memory={memory} />
      <Folder />
    </Page>
  );
});

const local = StyleSheet.create({
  setup: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  startColumn: {gap: 14, width: '100%', maxWidth: 460, alignItems: 'center'},
  stretch: {width: '100%', gap: 14},
  intro: {textAlign: 'center', paddingHorizontal: 16},
  group: {gap: 10},
  verdict: {fontWeight: '600'},
});
