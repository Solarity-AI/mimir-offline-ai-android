import React, {useContext, useRef, useState} from 'react';
import {
  Alert,
  FlatList,
  Keyboard,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import {observer} from 'mobx-react';
import {
  useDrawerStatus,
  type DrawerContentComponentProps,
} from '@react-navigation/drawer';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import Icon from 'react-native-vector-icons/MaterialCommunityIcons';
import DeviceInfo from 'react-native-device-info';
import dayjs from 'dayjs';

import {RenameModal} from '../../components/RenameModal';
import {
  chatSessionStore,
  NEW_SESSION_TITLE,
  type SessionMetaData,
} from '../../store';
import {L10nContext} from '../../utils';
import {t} from '../../locales';
import {searchTerm} from '../../utils/excerpt';
import {foldText} from '../../utils/foldText';
import {ROUTES} from '../../utils/navigationConstants';

import {IconAction, MimirMark, ReadFailure} from './Controls';
import {useMessageSearch} from './historySearch';
import {useSimpleColors} from './theme';

function titleOf(session: SessionMetaData) {
  return session.title && session.title !== NEW_SESSION_TITLE
    ? session.title
    : 'Untitled chat';
}

export const SimpleHistory = observer(
  ({navigation}: DrawerContentComponentProps) => {
    const c = useSimpleColors();
    const {savedChats: copy, components} = useContext(L10nContext);
    const pinCopy = components.sidebarContent;
    const insets = useSafeAreaInsets();
    const {width} = useWindowDimensions();
    const [query, setQuery] = useState('');
    const updatedAt = DeviceInfo.getLastUpdateTimeSync();
    const [renaming, setRenaming] = useState<SessionMetaData | null>(null);
    const opening = useRef<{id: string} | null>(null);
    const term = searchTerm(query);
    const search = useMessageSearch(term, useDrawerStatus() === 'open');
    const sessions = chatSessionStore.sessions
      .filter(
        session =>
          foldText(titleOf(session)).includes(term) ||
          search.excerpts.has(session.id),
      )
      .sort(
        (a, b) =>
          Number(b.pinned ?? false) - Number(a.pinned ?? false) ||
          Date.parse(b.date) - Date.parse(a.date),
      );

    const navigate = (route: string) => {
      opening.current = null;
      Keyboard.dismiss();
      // merge keeps the page's own parameters, such as the Models kind filter.
      navigation.navigate(route, undefined, {merge: true});
      navigation.closeDrawer();
    };
    const open = async (session: SessionMetaData) => {
      if (opening.current?.id === session.id) {
        return;
      }
      // A user can choose A, then B, then A again before the first read ends.
      const request = {id: session.id};
      opening.current = request;
      try {
        await chatSessionStore.setActiveSession(request.id);
        if (
          opening.current === request &&
          chatSessionStore.sessions.some(item => item.id === request.id)
        ) {
          navigate(ROUTES.CHAT);
        }
      } finally {
        if (opening.current === request) {
          opening.current = null;
        }
      }
    };

    const manage = (session: SessionMetaData) => {
      const name = titleOf(session);
      const confirmDelete = () =>
        Alert.alert(
          'Delete chat?',
          `“${name}” and its messages will be deleted from this phone.`,
          [
            {text: 'Cancel', style: 'cancel'},
            {
              text: 'Delete',
              style: 'destructive',
              onPress: () => chatSessionStore.deleteSession(session.id),
            },
          ],
        );
      // Android shows 3 buttons at most, so Back or a tap outside cancels.
      Alert.alert(
        name,
        undefined,
        [
          {
            text: session.pinned ? pinCopy.unpin : pinCopy.pin,
            onPress: () => chatSessionStore.togglePinSession(session.id),
          },
          {text: 'Rename', onPress: () => setRenaming(session)},
          {text: 'Delete', style: 'destructive', onPress: confirmDelete},
        ],
        {cancelable: true},
      );
    };

    return (
      <View
        testID="simple-history"
        style={[
          styles.drawer,
          {
            backgroundColor: c.surface,
            paddingTop: insets.top + 16,
            paddingBottom: Math.max(12, insets.bottom),
          },
        ]}>
        <View style={styles.brand}>
          <MimirMark size={34} />
          <Text style={[styles.brandName, {color: c.text}]}>Mimir</Text>
          <View style={styles.buildInfo}>
            <Text
              adjustsFontSizeToFit
              numberOfLines={1}
              style={[styles.buildText, {color: c.muted}]}>
              v{DeviceInfo.getVersion()}
            </Text>
            {updatedAt > 0 && (
              <Text
                adjustsFontSizeToFit
                numberOfLines={1}
                style={[styles.buildText, {color: c.muted}]}>
                installed {dayjs(updatedAt).format('YYYY-MM-DD HH:mm')}
              </Text>
            )}
          </View>
        </View>
        <Text
          accessibilityRole="header"
          style={[styles.heading, {color: c.text}]}>
          Chat history
        </Text>
        <View style={[styles.search, {backgroundColor: c.canvas}]}>
          <Icon name="magnify" color={c.muted} size={21} />
          <TextInput
            accessibilityLabel="Search chats"
            placeholder="Search chats"
            placeholderTextColor={c.muted}
            underlineColorAndroid="transparent"
            selectionColor={c.accent}
            autoCorrect={false}
            value={query}
            onChangeText={setQuery}
            returnKeyType="search"
            style={[styles.searchInput, {color: c.text}]}
          />
        </View>
        {term !== '' && (
          <Text
            testID="history-search-status"
            accessibilityLiveRegion="polite"
            style={[styles.status, {color: c.muted}]}>
            {search.state === 'searching'
              ? copy.searching
              : t(copy.count, {
                  shown: sessions.length,
                  total: chatSessionStore.sessions.length,
                })}
          </Text>
        )}
        {search.state === 'failed' && (
          <ReadFailure
            testID="history-search-failed"
            text={copy.searchFailed}
            onRetry={search.retry}
          />
        )}
        {chatSessionStore.sessionListError && (
          <ReadFailure
            testID="history-failed"
            text={copy.listFailed}
            onRetry={() => chatSessionStore.retrySessionList()}
          />
        )}
        <FlatList
          scrollsChildToFocus={false}
          data={sessions}
          keyExtractor={item => item.id}
          style={width >= 1440 ? styles.wideList : styles.list}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.listContent}
          extraData={[chatSessionStore.activeSessionId, search.excerpts]}
          ListEmptyComponent={
            // "No chats" is only true when the saved chats were read.
            chatSessionStore.sessionListError ||
            search.state !== 'done' ? undefined : (
              <Text style={[styles.empty, {color: c.muted}]}>
                {term
                  ? 'No chats found'
                  : 'Your conversations will appear here.'}
              </Text>
            )
          }
          renderItem={({item}) => {
            const selected = chatSessionStore.activeSessionId === item.id;
            const title = titleOf(item);
            const excerpt = search.excerpts.get(item.id);
            const label = [
              title,
              item.pinned && pinCopy.dateGroups.pinned,
              excerpt,
            ]
              .filter(Boolean)
              .join(', ');
            return (
              <View
                style={[styles.row, selected && {backgroundColor: c.raised}]}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  accessibilityState={{selected}}
                  onPress={() => open(item)}
                  onLongPress={() => manage(item)}
                  style={styles.sessionButton}>
                  <Text
                    numberOfLines={2}
                    style={[styles.rowTitle, {color: c.text}]}>
                    {title}
                  </Text>
                  {excerpt && (
                    <Text
                      numberOfLines={2}
                      style={[styles.excerpt, {color: c.muted}]}>
                      {excerpt}
                    </Text>
                  )}
                </Pressable>
                {item.pinned && (
                  <Icon
                    testID={`history-pinned-${item.id}`}
                    name="pin"
                    color={c.accent}
                    size={18}
                  />
                )}
                <IconAction
                  name="dots-horizontal"
                  label={`Manage ${title}`}
                  onPress={() => manage(item)}
                />
              </View>
            );
          }}
        />
        <View style={[styles.links, {borderColor: c.raised}]}>
          {[
            {name: ROUTES.MODELS, icon: 'layers-outline'},
            {name: ROUTES.DOCUMENTS, icon: 'file-document-outline'},
            {name: ROUTES.SETTINGS, icon: 'cog-outline'},
          ].map(link => (
            <Pressable
              key={link.name}
              testID={`drawer-item-${link.name.toLowerCase()}`}
              onPress={() => navigate(link.name)}
              accessibilityRole="button"
              style={({pressed}) => [
                styles.link,
                pressed && {backgroundColor: c.raised},
              ]}>
              <Icon name={link.icon} color={c.muted} size={22} />
              <Text style={[styles.linkText, {color: c.text}]}>
                {link.name}
              </Text>
            </Pressable>
          ))}
        </View>
        {renaming && (
          <RenameModal
            visible
            session={renaming}
            onClose={() => setRenaming(null)}
          />
        )}
      </View>
    );
  },
);

const styles = StyleSheet.create({
  drawer: {flex: 1, paddingHorizontal: 16},
  brand: {
    flexDirection: 'row',
    gap: 10,
    alignItems: 'center',
    marginBottom: 28,
  },
  brandName: {fontSize: 19, fontWeight: '600', letterSpacing: -0.3},
  buildInfo: {flex: 1, minWidth: 0},
  buildText: {fontSize: 14, lineHeight: 18, textAlign: 'right'},
  heading: {
    fontSize: 24,
    fontWeight: '600',
    letterSpacing: -0.5,
    marginBottom: 12,
  },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 48,
    borderRadius: 12,
    paddingHorizontal: 12,
  },
  searchInput: {flex: 1, fontSize: 16, paddingVertical: 8},
  list: {flex: 1, marginTop: 12},
  wideList: {flexGrow: 0, flexShrink: 1, marginVertical: 12},
  listContent: {paddingBottom: 8},
  empty: {
    paddingHorizontal: 4,
    paddingVertical: 16,
    lineHeight: 22,
    fontSize: 15,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 12,
    marginVertical: 2,
  },
  sessionButton: {
    flex: 1,
    justifyContent: 'center',
    minHeight: 48,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  status: {paddingHorizontal: 4, paddingTop: 8, fontSize: 14, lineHeight: 20},
  excerpt: {fontSize: 14, lineHeight: 20},
  rowTitle: {fontSize: 16, lineHeight: 22},
  links: {paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth},
  link: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 52,
    borderRadius: 12,
    paddingHorizontal: 12,
    gap: 16,
  },
  linkText: {fontSize: 16, fontWeight: '500'},
});
