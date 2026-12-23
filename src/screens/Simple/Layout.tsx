import React from 'react';
import {
  Alert,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import {ScrollView} from 'react-native-gesture-handler';
import {observer} from 'mobx-react';
import {useNavigation, type ParamListBase} from '@react-navigation/native';
import type {DrawerNavigationProp} from '@react-navigation/drawer';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {modelStore} from '../../store';
import {ROUTES} from '../../utils/navigationConstants';
import {
  isModelFolderSupported,
  MODEL_FOLDER_RELATIVE_PATH,
} from '../../services/modelFolder';
import {IconAction} from './Controls';
import {useSimpleColors} from './theme';

// From this width the Welcome and Models screens use more than the reading column.
export const LARGE_DISPLAY_WIDTH = 1200;

export function Page({
  title,
  bar,
  children,
  maxWidth = 760,
  persistentScrollbar,
}: React.PropsWithChildren<{
  title: string;
  /** Controls that stay in place while the page scrolls. */
  bar?: React.ReactNode;
  maxWidth?: number;
  /** Keeps the Android scroll bar visible on a list worth scrolling. */
  persistentScrollbar?: boolean;
}>) {
  const nav = useNavigation<DrawerNavigationProp<ParamListBase>>();
  const c = useSimpleColors();
  const edges = useSafeAreaInsets();
  const {width, height} = useWindowDimensions();
  const extraSpace = width > 900 && height > 700 ? 32 : 0;
  return (
    <View
      style={[
        styles.page,
        {
          paddingTop: edges.top + extraSpace,
          paddingBottom: edges.bottom,
          backgroundColor: c.canvas,
        },
      ]}>
      <View style={[styles.header, {maxWidth}]}>
        <IconAction
          name="arrow-left"
          label="Back to chat"
          onPress={() => nav.navigate(ROUTES.CHAT)}
        />
        <Text
          style={[styles.heading, {color: c.text}]}
          accessibilityRole="header">
          {title}
        </Text>
      </View>
      {bar && <View style={[styles.bar, {maxWidth}]}>{bar}</View>}
      <ScrollView
        style={styles.page}
        scrollsChildToFocus={false}
        persistentScrollbar={persistentScrollbar}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.column, {maxWidth}]}>
        {children}
      </ScrollView>
    </View>
  );
}

export function Action({
  label,
  onPress,
  disabled,
  primary,
  testID,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  primary?: boolean;
  testID?: string;
}) {
  const c = useSimpleColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{disabled: Boolean(disabled)}}
      disabled={disabled}
      testID={testID}
      style={({pressed}) => [
        styles.button,
        primary
          ? {backgroundColor: disabled ? c.raised : c.accent}
          : {borderWidth: 1, borderColor: c.border},
        pressed && styles.pressed,
      ]}
      onPress={onPress}>
      <Text
        style={[
          styles.action,
          {color: disabled ? c.muted : primary ? c.onAccent : c.accent},
        ]}>
        {label}
      </Text>
    </Pressable>
  );
}

export const Progress = ({label, value}: {label: string; value: number}) => {
  const c = useSimpleColors();
  const percent = Math.min(100, Math.max(0, Math.floor(value)));
  return (
    <View
      style={styles.progress}
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{min: 0, max: 100, now: percent}}>
      <Text style={[styles.meta, {color: c.muted}]}>
        {label} · {percent}%
      </Text>
      <View style={[styles.track, {backgroundColor: c.raised}]}>
        <View
          style={[
            styles.fill,
            {backgroundColor: c.accent, width: `${percent}%`},
          ]}
        />
      </View>
    </View>
  );
};

export const MoveProgress = observer(() => {
  const p = modelStore.modelFolder.progress;
  if (!p || p.phase !== 'migrate' || !p.total) {
    return null;
  }
  const part = p.totalBytes ? (p.bytes ?? 0) / p.totalBytes : 0;
  return (
    <Progress
      label={`Moving model ${p.index + 1} of ${p.total}`}
      value={(100 * (p.index + part)) / p.total}
    />
  );
});

export const Folder = observer(
  ({copiedFiles = false}: {copiedFiles?: boolean}) => {
    const c = useSimpleColors();
    const {width} = useWindowDimensions();
    const wide = width >= 900;
    if (!isModelFolderSupported()) {
      return (
        <Text style={[styles.meta, {color: c.muted}]}>
          Models are in private app storage on this device.
        </Text>
      );
    }
    const path =
      modelStore.modelFolder.relativePath || MODEL_FOLDER_RELATIVE_PATH;
    const allow = async () => {
      if (await modelStore.grantModelFolder().catch(() => false)) {
        await modelStore
          .rescanModelFolder({importForeign: 'models'})
          .catch(() =>
            Alert.alert(
              'Could not check copied models',
              'Check access to ' + path + ' and try again.',
            ),
          );
      }
    };
    const open = async () => {
      const opened = await modelStore.openModelFolder().catch(() => false);
      if (!opened) {
        Alert.alert(
          'Open your file manager',
          `Go to ${path} in internal storage.`,
        );
      }
    };
    return (
      <View
        style={[
          styles.panel,
          wide && styles.folderWide,
          {backgroundColor: c.surface},
        ]}>
        <View style={wide ? styles.folderInfoWide : styles.folderInfo}>
          <Text style={[styles.body, {color: c.text}]}>Models folder</Text>
          <Text style={[styles.meta, {color: c.muted}]} selectable>
            {path}
          </Text>
          <MoveProgress />
        </View>
        <View style={wide ? styles.folderActionWide : undefined}>
          <Action label="Open folder" testID="open-folder" onPress={open} />
          {copiedFiles && !modelStore.modelFolder.modelsFolderGranted && (
            <Action
              label="Allow access to copied models"
              testID="allow-copied-models"
              disabled={modelStore.modelFolder.busy}
              onPress={allow}
            />
          )}
        </View>
      </View>
    );
  },
);

export const styles = StyleSheet.create({
  page: {flex: 1},
  header: {
    width: '100%',
    maxWidth: 760,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 4,
    paddingRight: 16,
    minHeight: 56,
    gap: 4,
  },
  bar: {
    width: '100%',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingLeft: 4,
    paddingRight: 16,
    paddingBottom: 8,
  },
  column: {
    maxWidth: 760,
    alignSelf: 'center',
    width: '100%',
    gap: 18,
    padding: 16,
    paddingBottom: 24,
  },
  heading: {fontSize: 22, lineHeight: 29, fontWeight: '600'},
  body: {fontSize: 17, lineHeight: 24, fontWeight: '500'},
  meta: {fontSize: 15, lineHeight: 22},
  action: {fontWeight: '600', fontSize: 16, textAlign: 'center'},
  panel: {gap: 6, borderRadius: 16, paddingHorizontal: 16, paddingVertical: 12},
  row: {flexDirection: 'row', alignItems: 'center', gap: 8},
  grow: {flex: 1},
  button: {
    justifyContent: 'center',
    minHeight: 48,
    borderRadius: 24,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  pressed: {opacity: 0.68},
  progress: {gap: 8, paddingVertical: 8},
  track: {height: 6, borderRadius: 3, overflow: 'hidden'},
  fill: {height: 6},
  folderWide: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 16,
  },
  folderInfo: {gap: 4},
  folderInfoWide: {flex: 1, gap: 4},
  folderActionWide: {minWidth: 140},
});
