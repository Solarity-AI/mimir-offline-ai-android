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
import {t} from '../../locales';
import {hfStore} from '../../store';
import {hfRequestUrl, hfTokenFor, urls} from '../../config';
import {
  L10nContext,
  getLLMFiles,
  hfUserAgent,
  probeRemoteGGUFClassification,
} from '../../utils';
import type {HuggingFaceModel, ModelFile} from '../../utils/types';
import {Action, styles} from './Layout';
import {IconAction} from './Controls';
import {useSimpleColors} from './theme';
import {hasUncensoredMarker} from './library';

function requestHeaders(url: string) {
  const token = hfTokenFor(
    url,
    hfStore.shouldUseToken ? hfStore.hfToken : null,
  );
  const headers: Record<string, string> = {'User-Agent': hfUserAgent()};
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function readCardMarker(model: HuggingFaceModel) {
  if (hasUncensoredMarker([], model)) return true;
  const url = hfRequestUrl(urls.modelDownloadFile(model.id, 'README.md'));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const response = await fetch(url, {
      headers: {...requestHeaders(url), Range: 'bytes=0-65535'},
      signal: controller.signal,
    });
    const bytes = Number(response.headers.get('Content-Length'));
    if (
      !response.ok ||
      (response.status !== 206 && !(bytes > 0 && bytes <= 65536))
    )
      return false;
    return hasUncensoredMarker([(await response.text()).slice(0, 65536)]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function inspect(model: HuggingFaceModel, file: ModelFile) {
  if (file.ggufRole) return file;
  const url = hfRequestUrl(
    file.url || urls.modelDownloadFile(model.id, file.rfilename),
  );
  const headers = requestHeaders(url);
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

type SearchProps = {
  repo?: HuggingFaceModel;
  onSelectRepo: (repo?: HuggingFaceModel) => void;
  onQueryChange: (text: string) => void;
  count: string;
};

export const ModelSearch = observer((props: SearchProps) => {
  const {repo, onSelectRepo, onQueryChange, count} = props;
  const copy = React.useContext(L10nContext).models.library;
  const c = useSimpleColors();
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [loading, setLoading] = useState(false);
  const search = async () => {
    if (!query.trim() || loading || hfStore.isLoading) {
      return;
    }
    onSelectRepo(undefined);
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
      const [siblings, uncensoredModelCard] = await Promise.all([
        Promise.all(
          model.siblings.map((file, i) =>
            i < 8 ? inspect(model, file) : file,
          ),
        ),
        readCardMarker(model),
      ]);
      onSelectRepo({...model, siblings, uncensoredModelCard});
    } finally {
      setLoading(false);
    }
  };
  const files = repo ? getLLMFiles(repo.siblings).length : 0;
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
          placeholder={copy.search}
          placeholderTextColor={c.muted}
          style={[styles.grow, styles.body, {color: c.text}]}
          onSubmitEditing={search}
          onChangeText={s => {
            setQuery(s);
            onQueryChange(s);
            setSubmitted('');
            onSelectRepo(undefined);
          }}
        />
        <IconAction
          name="magnify"
          label={copy.online}
          disabled={!query.trim() || busy}
          onPress={search}
        />
      </View>
      <Text
        testID="library-count"
        accessibilityLiveRegion="polite"
        style={[styles.meta, {color: c.muted}]}>
        {count}
      </Text>
      {busy ? (
        <ActivityIndicator color={c.accent} />
      ) : submitted ? (
        <>
          {hfStore.error ? (
            <Text style={[styles.meta, {color: c.text}]}>
              {hfStore.error.code === 'rateLimit'
                ? hfStore.error.message
                : 'Could not reach these models. Try the search again.'}
            </Text>
          ) : repo ? (
            <View
              testID="selected-repo"
              style={[
                styles.panel,
                local.selected,
                {backgroundColor: c.surface, borderColor: c.accent},
              ]}>
              <Text
                accessibilityRole="header"
                style={[styles.body, local.selectedName, {color: c.text}]}>
                {repo.id}
              </Text>
              <Text style={[styles.meta, {color: c.muted}]}>
                {t(files === 1 ? copy.file : copy.files, {count: files})}
              </Text>
              <Action
                label="Back to results"
                onPress={() => onSelectRepo(undefined)}
              />
            </View>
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
  group: {gap: 8, width: '100%'},
  search: {minHeight: 48, borderRadius: 12, paddingLeft: 16, paddingRight: 4},
  selected: {borderWidth: 1.5},
  selectedName: {fontWeight: '600'},
});
