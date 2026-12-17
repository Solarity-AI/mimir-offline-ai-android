import React, {useState} from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {observer} from 'mobx-react';
import {hfStore, modelStore} from '../../store';
import {hfRequestUrl, hfTokenFor, urls} from '../../config';
import {
  getLLMFiles,
  L10nContext,
  hfUserAgent,
  probeRemoteGGUFClassification,
  sortModelFilesByFit,
} from '../../utils';
import type {HuggingFaceModel, ModelFile} from '../../utils/types';
import {
  optionalLargeLabel,
  isVerifiedModel,
  canFitInStorage,
} from '../../utils/recommendedModels';
import {
  sizeLabel,
  useSpaceLabel,
} from '../../components/RecommendedModelsCard/downloadSpace';
import {Action, Progress, styles} from './Layout';
import {IconAction} from './Controls';
import {download} from './library';
import {useSimpleColors} from './theme';

async function inspect(model: HuggingFaceModel, file: ModelFile) {
  if (file.ggufRole) {
    return file;
  }
  const url = hfRequestUrl(
    file.url || urls.modelDownloadFile(model.id, file.rfilename),
  );
  const token = hfTokenFor(
    url,
    hfStore.shouldUseToken ? hfStore.hfToken : null,
  );
  const headers: Record<string, string> = {'User-Agent': hfUserAgent()};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const probe = await probeRemoteGGUFClassification(url, {
    filename: file.rfilename,
    headers,
  }).catch(() => null);
  return probe
    ? {
        ...file,
        ggufRole: probe.classification.role,
        ggufMetadata: probe.metadata ?? file.ggufMetadata,
      }
    : file;
}

const FileChoices = observer(
  ({
    model,
    memory,
    free,
  }: {
    model: HuggingFaceModel;
    memory?: number;
    free?: number | null;
  }) => {
    const unverified = React.useContext(L10nContext).models.notVerified;
    const spaceLabel = useSpaceLabel();
    const c = useSimpleColors();
    const files = sortModelFilesByFit(getLLMFiles(model.siblings), model, {
      deviceMemoryBytes: memory,
      contextInitParams: modelStore.contextInitParams,
      includeVisionProjector: false,
    });
    return (
      <>
        {!files.length && (
          <Text style={[styles.meta, {color: c.muted}]}>
            No standalone chat models found.
          </Text>
        )}
        {files.map(({file, fit}) => {
          const id = `${model.id}/${file.rfilename}`;
          const job = modelStore.activeDownloads.find(
            item => item.modelId === id,
          );
          const onPhone = modelStore.models.find(
            item => item.id === id && item.isDownloaded,
          );
          return (
            <View
              key={id}
              style={[
                styles.panel,
                !job && local.result,
                {backgroundColor: c.surface},
              ]}>
              <Text style={[styles.body, {color: c.text}]}>
                {file.displayName ?? file.rfilename}
              </Text>
              <Text style={[styles.meta, {color: c.muted}]}>
                {sizeLabel(fit.weightsBytes)} ·{' '}
                {optionalLargeLabel(file.rfilename, fit) ??
                  (fit.kind === 'fits' ? 'Fits in memory' : fit.reason)}
              </Text>
              {!isVerifiedModel(model.id, file.rfilename, file.lfs?.oid) && (
                <Text style={[styles.meta, {color: c.muted}]}>
                  {unverified.title}. {unverified.body}
                </Text>
              )}
              {job ? (
                <Progress label="Downloading" value={job.progress} />
              ) : (
                <Action
                  label={
                    onPhone
                      ? 'On this phone'
                      : spaceLabel(fit.totalDownloadBytes, free)
                  }
                  disabled={
                    Boolean(onPhone) ||
                    !fit.canOneTapDownload ||
                    !canFitInStorage(
                      fit.totalDownloadBytes,
                      free ?? undefined,
                    ) ||
                    file.isCompleteSplit === false ||
                    !fit.weightsBytes
                  }
                  onPress={() => download(model, file)}
                />
              )}
            </View>
          );
        })}
      </>
    );
  },
);

type SearchProps = {memory?: number; free?: number | null};

export const ModelSearch = observer(({memory, free}: SearchProps) => {
  const c = useSimpleColors();
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [loading, setLoading] = useState(false);
  const [repo, setRepo] = useState<HuggingFaceModel>();
  const search = async () => {
    if (!query.trim() || loading || hfStore.isLoading) {
      return;
    }
    setRepo(undefined);
    setSubmitted(query.trim());
    hfStore.setSearchQuery(query.trim());
    await hfStore.fetchModels();
  };
  const choose = async (id: string) => {
    setLoading(true);
    try {
      hfStore.clearError();
      await hfStore.fetchModelData(id);
      const model = hfStore.getModelById(id);
      if (!model || hfStore.error) {
        return;
      }
      // Apply the same header-first classification and bounded probes as the full catalog.
      const siblings = await Promise.all(
        model.siblings.map((file, i) => (i < 8 ? inspect(model, file) : file)),
      );
      setRepo({...model, siblings});
    } finally {
      setLoading(false);
    }
  };
  const busy = loading || hfStore.isLoading;
  return (
    <View style={local.group}>
      <View style={[styles.row, local.search, {backgroundColor: c.surface}]}>
        <TextInput
          value={query}
          editable={!busy}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          accessibilityLabel="Search Hugging Face"
          placeholder="Search Hugging Face"
          placeholderTextColor={c.muted}
          style={[styles.grow, styles.body, {color: c.text}]}
          onSubmitEditing={search}
          onChangeText={s => {
            setQuery(s);
            setSubmitted('');
            setRepo(undefined);
          }}
        />
        <IconAction
          name="magnify"
          label="Search"
          disabled={!query.trim() || busy}
          onPress={search}
        />
      </View>
      {busy ? (
        <ActivityIndicator color={c.accent} />
      ) : submitted ? (
        <>
          {hfStore.error ? (
            <Text style={[styles.meta, {color: c.text}]}>
              Could not reach these models. Try the search again.
            </Text>
          ) : repo ? (
            <>
              <Action
                label="Back to results"
                onPress={() => setRepo(undefined)}
              />
              <Text style={[styles.meta, {color: c.muted}]}>{repo.id}</Text>
              <FileChoices model={repo} memory={memory} free={free} />
            </>
          ) : (
            <>
              {!hfStore.models.length && (
                <Text style={[styles.meta, {color: c.muted}]}>
                  No matching models.
                </Text>
              )}
              {hfStore.models.map(model => (
                <Pressable
                  key={model.id}
                  accessibilityRole="button"
                  style={[styles.panel, {backgroundColor: c.surface}]}
                  onPress={() => choose(model.id)}>
                  <Text style={[styles.body, {color: c.text}]}>{model.id}</Text>
                </Pressable>
              ))}
              {hfStore.hasMoreResults && (
                <Action
                  label="Show more"
                  onPress={() => hfStore.fetchMoreModels()}
                />
              )}
            </>
          )}
        </>
      ) : null}
    </View>
  );
});
const local = StyleSheet.create({
  group: {
    gap: 8,
    paddingTop: 8,
    width: '100%',
    maxWidth: 760,
    alignSelf: 'center',
  },
  result: {alignItems: 'flex-start'},
  search: {minHeight: 52, borderRadius: 18, paddingLeft: 16, paddingRight: 4},
});
