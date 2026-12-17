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
import {hfStore} from '../../store';
import {hfRequestUrl, hfTokenFor, urls} from '../../config';
import {
  L10nContext,
  hfUserAgent,
  probeRemoteGGUFClassification,
} from '../../utils';
import type {HuggingFaceModel, ModelFile} from '../../utils/types';
import {Action, styles} from './Layout';
import {IconAction} from './Controls';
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

type SearchProps = {
  renderFiles: (repo: HuggingFaceModel) => React.ReactNode;
  onQueryChange: (text: string) => void;
  count: string;
};

export const ModelSearch = observer((props: SearchProps) => {
  const {renderFiles, onQueryChange, count} = props;
  const copy = React.useContext(L10nContext).models.library;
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
          placeholder={copy.search}
          placeholderTextColor={c.muted}
          style={[styles.grow, styles.body, {color: c.text}]}
          onSubmitEditing={search}
          onChangeText={s => {
            setQuery(s);
            onQueryChange(s);
            setSubmitted('');
            setRepo(undefined);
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
              Could not reach these models. Try the search again.
            </Text>
          ) : repo ? (
            <>
              <Action
                label="Back to results"
                onPress={() => setRepo(undefined)}
              />
              <Text style={[styles.meta, {color: c.muted}]}>{repo.id}</Text>
              {renderFiles(repo)}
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
    width: '100%',
    maxWidth: 760,
    alignSelf: 'center',
  },
  search: {minHeight: 48, borderRadius: 12, paddingLeft: 16, paddingRight: 4},
});
