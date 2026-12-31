import React, {useContext, useEffect} from 'react';
import {Alert, View} from 'react-native';

import {observer} from 'mobx-react-lite';
import {ActivityIndicator, Button, Text} from 'react-native-paper';

import {
  sizeLabel,
  useFreeStorage,
  useSpaceLabel,
} from '../../components/RecommendedModelsCard/downloadSpace';
import {useTheme} from '../../hooks';
import {t} from '../../locales';
import {documentStore} from '../../store';
import {L10nContext} from '../../utils';
import {canFitInStorage} from '../../utils/recommendedModels';

import {createStyles} from './styles';

/** Gets and removes the model behind `/v1/embeddings`. */
export const LocalApiServerEmbeddings: React.FC = observer(() => {
  const theme = useTheme();
  const styles = createStyles(theme);
  const {common, documents, settings} = useContext(L10nContext);
  const copy = settings.localApiServer;
  const modelCopy = documents.searchModel;
  const {searchModelState: state, searchModelBytes: size} = documentStore;
  const free = useFreeStorage();
  const space = useSpaceLabel()(size, free);

  useEffect(() => {
    // Finds out if the model is on the phone.
    documentStore
      .open()
      .catch(error => console.warn('The documents were not opened:', error));
  }, []);

  const removeModel = () =>
    Alert.alert(
      modelCopy.deleteTitle,
      t(copy.embeddingsDelete, {size: sizeLabel(size)}),
      [
        {text: common.cancel, style: 'cancel'},
        {
          text: common.delete,
          style: 'destructive',
          onPress: () =>
            documentStore
              .deleteSearchModel()
              .catch(() => Alert.alert(modelCopy.deleteFailed)),
        },
      ],
    );

  return (
    <View style={styles.textContainer}>
      <Text variant="titleMedium" style={styles.textLabel}>
        {copy.embeddings}
      </Text>
      <Text variant="labelSmall" style={styles.textDescription}>
        {copy.embeddingsDescription}
      </Text>
      {state === 'checking' && <ActivityIndicator size="small" />}
      {state === 'missing' && (
        <>
          <Text variant="labelSmall" style={styles.textDescription}>
            {space}
          </Text>
          {documentStore.downloadError && (
            <Text
              variant="bodyMedium"
              accessibilityRole="alert"
              style={styles.errorText}>
              {modelCopy.downloadFailed}
            </Text>
          )}
          <Button
            testID="local-api-server-embeddings-download"
            mode="outlined"
            compact
            disabled={!canFitInStorage(size, free ?? undefined)}
            onPress={() => documentStore.downloadSearchModel()}>
            {modelCopy.download}
          </Button>
        </>
      )}
      {state === 'downloading' && (
        <>
          <Text variant="bodyMedium" testID="local-api-server-embeddings-state">
            {`${modelCopy.downloading} · ${Math.round(
              documentStore.downloadProgress,
            )}%`}
          </Text>
          <Button
            testID="local-api-server-embeddings-cancel"
            mode="text"
            compact
            onPress={() => documentStore.cancelDownload()}>
            {common.cancel}
          </Button>
        </>
      )}
      {state === 'ready' && (
        <>
          <Text variant="bodyMedium" testID="local-api-server-embeddings-state">
            {t(modelCopy.size, {size: sizeLabel(size)})}
          </Text>
          <Button
            testID="local-api-server-embeddings-delete"
            mode="text"
            compact
            onPress={removeModel}>
            {modelCopy.delete}
          </Button>
        </>
      )}
    </View>
  );
});
