import React, {useCallback, useContext, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {observer} from 'mobx-react';
import dayjs from 'dayjs';
import {
  errorCodes,
  isErrorWithCode,
  pick,
  types,
} from '@react-native-documents/picker';
import {
  NavigationRouteContext,
  useFocusEffect,
  useNavigation,
  type NavigationProp,
  type ParamListBase,
} from '@react-navigation/native';
import type {DrawerNavigationProp} from '@react-navigation/drawer';
import Icon from 'react-native-vector-icons/MaterialCommunityIcons';

import {documentStore} from '../../store';
import {L10nContext} from '../../utils';
import {t} from '../../locales';
import {
  sizeLabel,
  useFreeStorage,
  useSpaceLabel,
} from '../../components/RecommendedModelsCard/downloadSpace';
import {canFitInStorage} from '../../utils/recommendedModels';
import type {StoredDocument} from '../../repositories/DocumentRepository';
import {ROUTES} from '../../utils/navigationConstants';
import type {RootDrawerParamList} from '../../utils/types';
import {IconAction} from './Controls';
import {
  documentErrorText,
  documentKind,
  findDocuments,
  isUnreadable,
  type DocumentFilter,
} from './documentList';
import {Action, Page, Progress, styles} from './Layout';
import {useSimpleColors} from './theme';

/** From this number on, the list can be searched, filtered and sorted. */
const LONG_LIST = 6;
const PAGE_SIZE = 20;
/** More files that failed are only counted: the list stays on the screen. */
const SHOWN_FAILURES = 5;
/** Phones know no type for some Markdown files and call them plain bytes. */
const PICKED_TYPES = [
  types.pdf,
  types.docx,
  'text/*',
  'application/octet-stream',
];

const SearchModel = observer(() => {
  const c = useSimpleColors();
  const {searchModel: copy} = useContext(L10nContext).documents;
  const {cancel} = useContext(L10nContext).common;
  const free = useFreeStorage();
  const size = documentStore.searchModelBytes;
  const space = useSpaceLabel()(size, free);

  if (documentStore.searchModelState === 'downloading') {
    return (
      <View style={[styles.panel, {backgroundColor: c.surface}]}>
        <Progress
          label={copy.downloading}
          value={documentStore.downloadProgress}
        />
        <Text style={[styles.meta, {color: c.muted}]}>{copy.waiting}</Text>
        <Action
          label={cancel}
          testID="search-model-cancel"
          onPress={() => documentStore.cancelDownload()}
        />
      </View>
    );
  }
  return (
    <View style={[styles.panel, {backgroundColor: c.surface}]}>
      <Text style={[styles.body, {color: c.text}]}>{copy.why}</Text>
      <Text style={[styles.meta, {color: c.muted}]}>{space}</Text>
      {documentStore.downloadError && (
        <Text accessibilityRole="alert" style={[styles.meta, {color: c.text}]}>
          {copy.downloadFailed}
        </Text>
      )}
      <Action
        primary
        label={copy.download}
        testID="search-model-download"
        disabled={!canFitInStorage(size, free ?? undefined)}
        onPress={() => documentStore.downloadSearchModel()}
      />
    </View>
  );
});

const FailedImports = observer(() => {
  const c = useSimpleColors();
  const {documents: copy, common} = useContext(L10nContext);
  const [isOpen, setIsOpen] = useState(false);
  const failed = documentStore.failedImports;
  if (failed.length === 0) {
    return null;
  }
  return (
    <View
      accessibilityRole="alert"
      style={[styles.panel, {backgroundColor: c.surface}]}>
      <View style={styles.row}>
        <Pressable
          testID="failed-imports"
          accessibilityRole="button"
          accessibilityState={{expanded: isOpen}}
          onPress={() => setIsOpen(!isOpen)}
          style={({pressed}) => [
            styles.row,
            styles.grow,
            sheet.notice,
            pressed && styles.pressed,
          ]}>
          <Icon name="alert-circle-outline" size={24} color={c.text} />
          <Text style={[styles.body, sheet.shrink, {color: c.text}]}>
            {failed.length === 1
              ? copy.notAddedOne
              : t(copy.notAdded, {count: failed.length})}
          </Text>
          <Icon
            name={isOpen ? 'chevron-up' : 'chevron-down'}
            size={24}
            color={c.muted}
          />
        </Pressable>
        <IconAction
          name="close"
          label={common.dismiss}
          testID="failed-imports-dismiss"
          onPress={() => documentStore.clearFailedImports()}
        />
      </View>
      {isOpen &&
        failed.slice(0, SHOWN_FAILURES).map(({name, error}, i) => (
          <Text key={i} style={[styles.meta, {color: c.text}]}>
            {name}:{' '}
            {documentErrorText(
              error,
              copy.errors,
              isUnreadable(error) ? copy.errors.notRead : copy.errors.notAdded,
            )}
          </Text>
        ))}
      {isOpen && failed.length > SHOWN_FAILURES && (
        <Text style={[styles.meta, {color: c.muted}]}>
          {t(copy.moreFailed, {count: failed.length - SHOWN_FAILURES})}
        </Text>
      )}
    </View>
  );
});

type RowProps = {
  document: StoredDocument;
  /** Undefined while the user is not choosing documents. */
  chosen?: boolean;
  onToggle: () => void;
  onDelete: () => void;
};

const DocumentRow = observer(
  ({document, chosen, onToggle, onDelete}: RowProps) => {
    const c = useSimpleColors();
    const {documents: copy} = useContext(L10nContext);
    const nav = useNavigation<NavigationProp<RootDrawerParamList>>();
    const {id, title, status, pageCount, createdAt} = document;
    const kind = documentKind(document);
    const done = documentStore.progress.get(id);
    const isReady = done === undefined && status === 'ready';
    const isStopped = done === undefined && status !== 'ready';
    const error = documentStore.errors.get(id);
    const hasFailed = status === 'failed' || error !== undefined;
    const isChoosing = chosen !== undefined;
    // Without the search model no document can be searched.
    const isFindable = isReady && documentStore.searchModelState === 'ready';
    const icon = isFindable
      ? 'check-circle-outline'
      : isChoosing && !isReady
        ? hasFailed
          ? 'alert-circle-outline'
          : 'clock-outline'
        : undefined;
    // Outside of choosing, a line of its own says more.
    const state =
      isChoosing &&
      !isReady &&
      (isStopped ? copy.filters.open : copy.preparing);
    const facts = [
      state,
      copy.kinds[kind],
      // Only a PDF has pages of its own.
      kind === 'pdf' &&
        pageCount > 0 &&
        (pageCount === 1 ? copy.onePage : t(copy.pages, {count: pageCount})),
      // With a state in front, a small phone has no place for the date.
      !state && dayjs(createdAt).format('YYYY-MM-DD'),
    ].filter(Boolean);
    const text = (
      <>
        <Text numberOfLines={3} style={[styles.body, {color: c.text}]}>
          {title}
        </Text>
        <View style={sheet.facts}>
          {icon && (
            <Icon
              name={icon}
              size={18}
              color={isChoosing ? c.muted : c.accent}
              accessibilityLabel={isFindable ? copy.filters.ready : undefined}
            />
          )}
          <Text style={[styles.meta, sheet.shrink, {color: c.muted}]}>
            {facts.join(' · ')}
          </Text>
        </View>
      </>
    );

    if (isChoosing) {
      return (
        <Pressable
          testID={`document-${id}`}
          accessibilityRole="checkbox"
          accessibilityLabel={title}
          accessibilityState={{checked: chosen}}
          onPress={onToggle}
          style={({pressed}) => [
            styles.panel,
            styles.row,
            {backgroundColor: chosen ? c.raised : c.surface},
            pressed && styles.pressed,
          ]}>
          <Icon
            name={chosen ? 'checkbox-marked' : 'checkbox-blank-outline'}
            size={24}
            color={chosen ? c.accent : c.muted}
          />
          <View style={styles.grow}>{text}</View>
        </Pressable>
      );
    }
    return (
      <View
        testID={`document-${id}`}
        style={[
          styles.panel,
          {backgroundColor: c.surface},
          isReady && sheet.openRow,
        ]}>
        <View style={styles.row}>
          {isReady ? (
            <Pressable
              testID={`open-document-${id}`}
              accessibilityRole="button"
              onPress={() =>
                nav.navigate(ROUTES.DOCUMENT, {id, from: ROUTES.DOCUMENTS})
              }
              style={({pressed}) => [
                styles.grow,
                sheet.open,
                pressed && styles.pressed,
              ]}>
              {text}
            </Pressable>
          ) : (
            <View style={styles.grow}>{text}</View>
          )}
          <IconAction
            name="trash-can-outline"
            label={t(copy.delete, {name: title})}
            testID={`document-delete-${id}`}
            onPress={onDelete}
          />
        </View>
        {done !== undefined && (
          <Progress label={copy.preparing} value={100 * done} />
        )}
        {isStopped && (
          <View style={sheet.facts}>
            <Icon
              name={hasFailed ? 'alert-circle-outline' : 'clock-outline'}
              size={18}
              color={c.text}
            />
            <Text
              accessibilityRole="alert"
              style={[styles.meta, styles.grow, {color: c.text}]}>
              {hasFailed
                ? documentErrorText(error, copy.errors, copy.errors.notPrepared)
                : copy.needsModel}
            </Text>
          </View>
        )}
        {isStopped && documentStore.searchModelState === 'ready' && (
          <Action
            label={copy.tryAgain}
            testID={`document-again-${id}`}
            onPress={() => documentStore.prepareAgain(id)}
          />
        )}
      </View>
    );
  },
);

type ChipProps = {label: string; checked: boolean; onPress: () => void};

function Chip({label, checked, onPress}: ChipProps) {
  const c = useSimpleColors();
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{checked}}
      onPress={onPress}
      style={({pressed}) => [
        styles.button,
        sheet.chip,
        checked
          ? {backgroundColor: c.accent, borderColor: c.accent}
          : {borderColor: c.border},
        pressed && styles.pressed,
      ]}>
      <Text style={[styles.action, {color: checked ? c.onAccent : c.text}]}>
        {label}
      </Text>
    </Pressable>
  );
}

/** What the list shows. The search, filter and order are the page's address. */
function useDocumentView() {
  const nav = useNavigation<DrawerNavigationProp<ParamListBase>>();
  // useRoute throws without a screen.
  const params = useContext(NavigationRouteContext)?.params as
    | {find?: unknown; state?: unknown; sort?: unknown}
    | undefined;
  const all = documentStore.documents;
  // A choice in the address hides nothing once its controls are gone.
  const isLong = all.length >= LONG_LIST;
  const find = isLong && typeof params?.find === 'string' ? params.find : '';
  const filter: DocumentFilter =
    isLong && (params?.state === 'ready' || params?.state === 'open')
      ? params.state
      : 'all';
  const byName = isLong && params?.sort === 'name';
  const found = findDocuments(all, {
    find,
    filter,
    byName,
    isPreparing: id => documentStore.progress.has(id),
  });
  const change = (values: {find?: string; state?: string; sort?: string}) =>
    nav.setParams(values);
  return {all, isLong, find, filter, byName, found, change};
}

type ListProps = {
  view: ReturnType<typeof useDocumentView>;
  /** Null while the user is not choosing documents. */
  chosen: ReadonlySet<string> | null;
  onChoose: (chosen: ReadonlySet<string>) => void;
  onDelete: (documents: readonly StoredDocument[]) => void;
};

const DocumentList = observer(
  ({view, chosen, onChoose, onDelete}: ListProps) => {
    const c = useSimpleColors();
    const {documents: copy} = useContext(L10nContext);
    const {all, isLong, find, filter, byName, found, change} = view;
    const [limit, setLimit] = useState(PAGE_SIZE);

    const toggle = (id: string) => {
      const next = new Set(chosen);
      if (!next.delete(id)) {
        next.add(id);
      }
      onChoose(next);
    };

    if (all.length === 0) {
      return (
        <Text style={[styles.meta, {color: c.muted}]}>{copy.noDocuments}</Text>
      );
    }
    return (
      <View style={sheet.group}>
        {isLong && (
          <>
            <View
              style={[
                sheet.search,
                {backgroundColor: c.surface},
                find !== '' && sheet.searchFilled,
              ]}>
              <Icon name="magnify" color={c.muted} size={21} />
              <TextInput
                testID="documents-search"
                accessibilityLabel={copy.search}
                placeholder={copy.search}
                placeholderTextColor={c.muted}
                underlineColorAndroid="transparent"
                selectionColor={c.accent}
                autoCorrect={false}
                value={find}
                onChangeText={text => change({find: text || undefined})}
                returnKeyType="search"
                style={[sheet.searchInput, {color: c.text}]}
              />
              <Text
                accessibilityLiveRegion="polite"
                style={[styles.meta, {color: c.muted}]}>
                {t(copy.count, {shown: found.length, total: all.length})}
              </Text>
              {find !== '' && (
                <IconAction
                  name="close"
                  label={copy.searchClear}
                  testID="documents-search-clear"
                  onPress={() => change({find: undefined})}
                />
              )}
            </View>
            <View style={[styles.row, sheet.beside]}>
              <View style={[sheet.chips, styles.grow]}>
                {(['ready', 'open'] as const).map(state => (
                  <Chip
                    key={state}
                    label={copy.filters[state]}
                    checked={filter === state}
                    onPress={() =>
                      change({state: filter === state ? undefined : state})
                    }
                  />
                ))}
              </View>
              {!chosen && (
                <IconAction
                  name="checkbox-multiple-marked-outline"
                  label={copy.choose}
                  testID="documents-choose"
                  disabled={found.length === 0}
                  onPress={() => onChoose(new Set())}
                />
              )}
              <IconAction
                name={
                  byName
                    ? 'sort-alphabetical-ascending'
                    : 'sort-calendar-descending'
                }
                label={byName ? copy.sortNewest : copy.sortName}
                testID="documents-sort"
                onPress={() => change({sort: byName ? undefined : 'name'})}
              />
            </View>
          </>
        )}
        {found.length === 0 && (
          <>
            <Text style={[styles.meta, {color: c.text}]}>{copy.noMatches}</Text>
            <Action
              label={copy.showAll}
              testID="documents-show-all"
              onPress={() => change({find: undefined, state: undefined})}
            />
          </>
        )}
        {found.slice(0, limit).map(document => (
          <DocumentRow
            key={document.id}
            document={document}
            chosen={chosen?.has(document.id)}
            onToggle={() => toggle(document.id)}
            onDelete={() => onDelete([document])}
          />
        ))}
        {found.length > limit && (
          <Action
            label={copy.showMore}
            testID="documents-more"
            onPress={() => setLimit(limit + PAGE_SIZE)}
          />
        )}
      </View>
    );
  },
);

export const SimpleDocuments = observer(() => {
  const c = useSimpleColors();
  const {documents: copy, common} = useContext(L10nContext);
  const nav = useNavigation<NavigationProp<ParamListBase>>();
  const [hasFailed, setHasFailed] = useState(false);
  const [isPicking, setIsPicking] = useState(false);
  const [marked, setMarked] = useState<ReadonlySet<string> | null>(null);
  const view = useDocumentView();
  const {searchModelState, isLoaded} = documentStore;
  const size = sizeLabel(documentStore.searchModelBytes);
  // A list that got short has no controls to choose with.
  const chosen = view.isLong ? marked : null;
  const isChoosing = chosen !== null;
  useFocusEffect(
    useCallback(() => {
      if (!isChoosing) {
        return undefined;
      }
      const back = BackHandler.addEventListener('hardwareBackPress', () => {
        setMarked(null);
        return true;
      });
      return () => back.remove();
    }, [isChoosing]),
  );
  // Only what the user can see in the list is deleted.
  const picked = view.found.filter(({id}) => chosen?.has(id));
  const askable = documentStore.searchable
    .filter(({id}) => picked.some(document => document.id === id))
    .map(({id}) => id);

  const open = useCallback(() => {
    setHasFailed(false);
    documentStore.open().catch(() => setHasFailed(true));
  }, []);
  // On each visit: a question can prepare a document again, and that can fail.
  useFocusEffect(open);
  // Choosing ends when the user leaves the page.
  useFocusEffect(useCallback(() => () => setMarked(null), []));

  const add = async () => {
    setIsPicking(true);
    try {
      const files = await pick({type: PICKED_TYPES, allowMultiSelection: true});
      documentStore.importFiles(
        files.map(({uri, name, type}) => ({
          uri,
          name: name ?? copy.unnamed,
          mimeType: type ?? '',
        })),
      );
    } catch (error) {
      const isClosed =
        isErrorWithCode(error) &&
        (error.code === errorCodes.OPERATION_CANCELED ||
          error.code === errorCodes.IN_PROGRESS);
      if (!isClosed) {
        Alert.alert(copy.pickFailed);
      }
    } finally {
      setIsPicking(false);
    }
  };
  const remove = (documents: readonly StoredDocument[]) =>
    Alert.alert(
      documents.length === 1
        ? t(copy.deleteTitle, {name: documents[0].title})
        : t(copy.deleteMany, {count: documents.length}),
      documents.length === 1 ? copy.deleteText : copy.deleteTextMany,
      [
        {text: common.cancel, style: 'cancel'},
        {
          text: common.delete,
          style: 'destructive',
          onPress: async () => {
            setMarked(null);
            try {
              await documentStore.deleteDocuments(documents.map(({id}) => id));
            } catch {
              Alert.alert(copy.deleteFailed);
            }
          },
        },
      ],
    );
  const removeModel = () =>
    Alert.alert(
      copy.searchModel.deleteTitle,
      t(copy.searchModel.deleteText, {size}),
      [
        {text: common.cancel, style: 'cancel'},
        {
          text: common.delete,
          style: 'destructive',
          onPress: () =>
            documentStore
              .deleteSearchModel()
              .catch(() => Alert.alert(copy.searchModel.deleteFailed)),
        },
      ],
    );

  if (!isLoaded || searchModelState === 'checking') {
    return (
      <Page title={copy.title}>
        {hasFailed ? (
          <>
            <Text
              accessibilityRole="alert"
              style={[styles.meta, {color: c.text}]}>
              {copy.openFailed}
            </Text>
            <Action
              primary
              label={copy.tryAgain}
              testID="documents-open-again"
              onPress={open}
            />
          </>
        ) : (
          <ActivityIndicator color={c.accent} />
        )}
      </Page>
    );
  }
  const addOrDownload =
    searchModelState === 'ready' ? (
      <View style={sheet.group}>
        <Action
          primary
          label={copy.add}
          testID="documents-add"
          disabled={isPicking}
          onPress={add}
        />
        {view.all.length === 0 && (
          <Text style={[styles.meta, {color: c.muted}]}>{copy.addHint}</Text>
        )}
      </View>
    ) : (
      <SearchModel />
    );
  return (
    <Page
      title={copy.title}
      bar={
        chosen && (
          <>
            <IconAction
              name="close"
              label={copy.chooseEnd}
              testID="documents-choose-end"
              onPress={() => setMarked(null)}
            />
            <Action
              label={copy.chooseAll}
              testID="documents-choose-all"
              onPress={() => setMarked(new Set(view.found.map(({id}) => id)))}
            />
            <View style={styles.grow} />
            <IconAction
              name="message-question-outline"
              label={t(copy.ask, {count: askable.length})}
              testID="documents-ask-chosen"
              disabled={askable.length === 0}
              onPress={() => {
                documentStore.setAsking(askable);
                setMarked(null);
                nav.navigate(ROUTES.CHAT);
              }}
            />
            <Action
              primary
              label={
                picked.length > 0
                  ? t(copy.deleteChosen, {count: picked.length})
                  : common.delete
              }
              testID="documents-delete"
              disabled={picked.length === 0}
              onPress={() => remove(picked)}
            />
          </>
        )
      }>
      {!chosen && addOrDownload}
      <FailedImports />
      <DocumentList
        view={view}
        chosen={chosen}
        onChoose={setMarked}
        onDelete={remove}
      />
      {searchModelState === 'ready' && !chosen && (
        <View style={[styles.row, sheet.beside]}>
          <Text style={[styles.meta, styles.grow, {color: c.muted}]}>
            {t(copy.searchModel.size, {size})}
          </Text>
          <IconAction
            name="trash-can-outline"
            label={copy.searchModel.delete}
            testID="search-model-delete"
            disabled={documentStore.progress.size > 0}
            onPress={removeModel}
          />
        </View>
      )}
    </Page>
  );
});

const sheet = StyleSheet.create({
  group: {gap: 12},
  /** Its last icon is in line with the icons of the rows. */
  beside: {paddingRight: 16},
  notice: {minHeight: 48},
  facts: {flexDirection: 'row', alignItems: 'center', gap: 6},
  /** The place to tap goes up to the edge of the row. */
  openRow: {paddingLeft: 0, paddingVertical: 0},
  open: {
    justifyContent: 'center',
    minHeight: 48,
    paddingLeft: 16,
    paddingVertical: 12,
  },
  shrink: {flexShrink: 1},
  chips: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  chip: {minWidth: 48, borderWidth: 1},
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 48,
    borderRadius: 12,
    paddingHorizontal: 12,
  },
  searchFilled: {paddingRight: 0},
  searchInput: {flex: 1, minHeight: 48, fontSize: 16, paddingVertical: 8},
});
