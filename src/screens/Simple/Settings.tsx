import React, {useState} from 'react';
import {Alert, Text, View} from 'react-native';
import {observer} from 'mobx-react';
import DeviceInfo from 'react-native-device-info';
import {ModelLoadProblemSheet} from '../../components/ModelLoadProblemSheet';
import {modelStore, uiStore} from '../../store';
import {Action, Folder, Page, styles} from './Layout';
import {useSimpleColors} from './theme';

export const SimpleSettings = observer(() => {
  const c = useSimpleColors();
  const [open, setOpen] = useState(false);
  const problem = modelStore.modelLoadError;
  return (
    <Page title="Settings">
      <View style={[styles.panel, {backgroundColor: c.surface}]}>
        <Text style={[styles.body, {color: c.text}]}>Appearance</Text>
        <View style={styles.row}>
          {(['light', 'dark'] as const).map(mode => (
            <View key={mode} style={styles.grow}>
              <Action
                primary={uiStore.colorScheme === mode}
                label={mode === 'dark' ? 'Dark' : 'Light'}
                onPress={() => uiStore.setColorScheme(mode)}
              />
            </View>
          ))}
        </View>
      </View>
      <Folder />
      <View style={[styles.panel, {backgroundColor: c.surface}]}>
        <Text style={[styles.body, {color: c.text}]}>
          Mimir · {DeviceInfo.getVersion()}
        </Text>
        <Action
          label="Problem report"
          testID="problem-report"
          onPress={() => {
            if (problem) {
              setOpen(true);
            } else {
              Alert.alert(
                'Problem report',
                'No model loading problems to report in this session.',
              );
            }
          }}
        />
      </View>
      {problem && (
        <ModelLoadProblemSheet
          isVisible={open}
          onClose={() => setOpen(false)}
          error={problem}
          screen="Models"
        />
      )}
    </Page>
  );
});
