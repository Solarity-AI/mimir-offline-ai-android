import React, {useCallback, useContext, useState} from 'react';
import {Alert, View} from 'react-native';

import {observer} from 'mobx-react-lite';
import {Button, List, Text} from 'react-native-paper';

import {useTheme} from '../../../hooks';

import {createStyles} from './styles';

import {modelStore} from '../../../store';
import {t} from '../../../locales';
import {L10nContext, formatBytes} from '../../../utils';
import {MODEL_FOLDER_RELATIVE_PATH} from '../../../services/modelFolder';

/**
 * The visible models folder (Android 11+): where models are, their total size,
 * "Show folder" and "Rescan". Closed it shows only the count and size.
 */
export const ModelFolderCard: React.FC = observer(() => {
  const theme = useTheme();
  const styles = createStyles(theme);
  const l10n = useContext(L10nContext);
  const strings = l10n.models.folder;
  const [expanded, setExpanded] = useState(false);

  const folder = modelStore.modelFolder;
  const relativePath = folder.relativePath ?? MODEL_FOLDER_RELATIVE_PATH;

  const summary = t(strings.summary, {
    count: folder.modelCount,
    size: formatBytes(folder.totalBytes),
  });

  const statusLine = (() => {
    if (folder.progress) {
      const template =
        folder.progress.phase === 'import'
          ? strings.importing
          : strings.migrating;
      return t(template, {
        name: folder.progress.name,
        index: folder.progress.index + 1,
        total: folder.progress.total,
      });
    }
    if (folder.busy) {
      return strings.checking;
    }
    return undefined;
  })();

  const reasonFor = (status: string) =>
    (strings.statuses as Record<string, string>)[status] ??
    strings.statuses.unknown;

  const handleShowFolder = useCallback(async () => {
    const opened = await modelStore.openModelFolder().catch(() => false);
    if (!opened) {
      Alert.alert(strings.title, t(strings.openFailed, {path: relativePath}));
    }
  }, [strings, relativePath]);

  const handleRescan = useCallback(() => {
    if (folder.folderGranted) {
      modelStore.rescanModelFolder({fullCheck: true, importForeign: true});
      return;
    }
    Alert.alert(strings.grantTitle, strings.grantMessage, [
      {
        text: strings.notNow,
        style: 'cancel',
        onPress: () => {
          modelStore.rescanModelFolder({fullCheck: true, importForeign: false});
        },
      },
      {
        text: strings.allow,
        onPress: async () => {
          const granted = await modelStore
            .grantModelFolder()
            .catch(() => false);
          modelStore.rescanModelFolder({
            fullCheck: true,
            importForeign: granted,
          });
        },
      },
    ]);
  }, [folder.folderGranted, strings]);

  return (
    <View style={styles.container} testID="model-folder-card">
      <List.Accordion
        testID="model-folder-accordion"
        title={strings.title}
        titleStyle={styles.title}
        description={statusLine ?? summary}
        descriptionStyle={styles.description}
        expanded={expanded}
        onPress={() => setExpanded(value => !value)}
        style={styles.accordion}>
        <View style={styles.body}>
          <Text style={styles.location} selectable>
            {t(strings.location, {path: relativePath})}
          </Text>
          <Text style={styles.hint}>{strings.hint}</Text>
          {statusLine && <Text style={styles.status}>{summary}</Text>}
          {folder.lastMigration && folder.lastMigration.moved > 0 && (
            <Text style={styles.status} testID="model-folder-moved">
              {t(strings.moved, {count: folder.lastMigration.moved})}
            </Text>
          )}
          {folder.lastMigration && folder.lastMigration.waiting > 0 && (
            <Text style={styles.hint} testID="model-folder-waiting">
              {t(strings.waiting, {count: folder.lastMigration.waiting})}
            </Text>
          )}
          {folder.flagged.length > 0 && (
            <View testID="model-folder-flagged">
              <Text style={styles.flaggedTitle}>{strings.flaggedTitle}</Text>
              {folder.flagged.map(file => (
                <Text key={file.path} style={styles.flaggedItem}>
                  {`${file.name}: ${reasonFor(file.status)}`}
                </Text>
              ))}
            </View>
          )}
          <View style={styles.buttons}>
            <Button
              testID="model-folder-show"
              mode="outlined"
              icon="folder-open-outline"
              onPress={handleShowFolder}>
              {strings.showFolder}
            </Button>
            <Button
              testID="model-folder-rescan"
              mode="contained-tonal"
              icon="refresh"
              disabled={folder.busy}
              onPress={handleRescan}>
              {strings.rescan}
            </Button>
          </View>
        </View>
      </List.Accordion>
    </View>
  );
});
