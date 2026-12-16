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
  hfUserAgent,
  probeRemoteGGUFClassification,
  sortModelFilesByFit,
} from '../../utils';
import type {HuggingFaceModel, ModelFile} from '../../utils/types';
import {optionalLargeLabel} from '../../utils/recommendedModels';
import {Action, Progress, styles} from './Layout';
import {IconAction} from './Controls';
import {download, fitLabel, sizeLabel} from './library';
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
  ({model, memory}: {model: HuggingFaceModel; memory?: number}) => {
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
          const local = modelStore.models.find(
            item => item.id === id && item.isDownloaded,
          );
          return (
            <View key={id} style={[styles.panel, {backgroundColor: c.surface}]}>
              <Text style={[styles.body, {color: c.text}]}>
                {file.displayName ?? file.rfilename}
              </Text>
              <Text style={[styles.meta, {color: c.muted}]}>
                {sizeLabel(fit.weightsBytes)} ·{' '}
                {optionalLargeLabel(file.rfilename, fit) ?? fitLabel(fit.kind)}
              </Text>
              {job ? (
                <Progress label="Downloading" value={job.progress} />
              ) : (
                <Action
                  label={local ? 'On this phone' : 'Download'}
                  disabled={
                    Boolean(local) ||
                    !fit.canOneTapDownload ||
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

export const ModelSearch = observer(({memory}: {memory?: number}) => {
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
              <FileChoices model={repo} memory={memory} />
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
  group: {gap: 8},
  search: {minHeight: 52, borderRadius: 18, paddingLeft: 16, paddingRight: 4},
});
