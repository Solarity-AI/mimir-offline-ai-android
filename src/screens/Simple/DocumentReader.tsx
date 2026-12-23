import React, {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  BackHandler,
  FlatList,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import {
  useFocusEffect,
  useNavigation,
  useRoute,
  type NavigationProp,
  type ParamListBase,
  type RouteProp,
} from '@react-navigation/native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';

import {t} from '../../locales';
import {
  documentRepository,
  type StoredDocument,
} from '../../repositories/DocumentRepository';
import type {DocPage} from '../../services/rag/chunk';
import {
  DocumentTextError,
  readDocumentText,
} from '../../services/rag/documentText';
import {documentPath} from '../../services/rag/indexer';
import {L10nContext} from '../../utils';
import {ROUTES} from '../../utils/navigationConstants';
import type {RootDrawerParamList} from '../../utils/types';
import {IconAction} from './Controls';
import {Action, styles} from './Layout';
import {useSimpleColors} from './theme';

/** A text file can be 1 page of 2,000,000 characters: too much for 1 `Text`. */
const MAX_BLOCK_CHARS = 2000;
/** A cited part that starts deeper in its line than this starts a new line. */
const MAX_CHARS_BEFORE_MARK = 300;
/**
 * Blocks that are added on top at a time. The list draws its first 10 rows at
 * once, so it never has to guess how high the new ones are.
 */
const BLOCKS_PER_STEP = 10;
const KEEP_PLACE = {minIndexForVisible: 0};

type Place = RootDrawerParamList['Document'];
/** `[start, end)` in the text of a page. */
type Mark = {start: number; end: number};
/** A part of the text of a page that starts at `start`. */
type Block = {start: number; text: string};
/** The last document that was read: a 2nd citation does not read it again. */
type LastRead = {id: string; pages: Promise<DocPage[]>};
type Content =
  | {pages: DocPage[]}
  | {
      problem: 'removed' | 'noFile' | 'failed';
      /** Why the file can't be read, if that is known. */
      reason?: string;
      /** The cited part as the search saved it. */
      saved?: string;
    };

/** This place, or 1 before it when it is between the 2 halves of an emoji. */
const wholeCharacter = (text: string, place: number) =>
  /^[\ud800-\udbff][\udc00-\udfff]$/.test(text.slice(place - 1, place + 1))
    ? place - 1
    : place;

/**
 * Cuts the text of a page into blocks, at the end of a line where that is
 * possible. A block starts where the line with `markStart` starts. The line
 * break between 2 blocks is in none of them: each one starts on a new line.
 */
export function pageBlocks(text: string, markStart = 0): Block[] {
  const lineStart =
    markStart > 0 ? text.lastIndexOf('\n', markStart - 1) + 1 : 0;
  const cut =
    markStart - lineStart > MAX_CHARS_BEFORE_MARK
      ? wholeCharacter(text, markStart)
      : lineStart;
  const blocks: Block[] = [];
  let start = 0;
  while (start < text.length) {
    let next = Math.min(start + MAX_BLOCK_CHARS, text.length);
    if (start < cut && cut <= next) {
      next = cut;
    } else if (next < text.length) {
      // Looks at this part only: the whole text can be 1 line.
      const part = text.slice(start, next);
      const length = part.lastIndexOf('\n') + 1 || part.lastIndexOf(' ') + 1;
      next = length ? start + length : wholeCharacter(text, next);
    }
    const end = text[next - 1] === '\n' ? next - 1 : next;
    blocks.push({start, text: text.slice(start, end)});
    start = next;
  }
  return blocks;
}

function readPages(
  document: StoredDocument,
  lastRead: React.RefObject<LastRead | null>,
): Promise<DocPage[]> {
  if (lastRead.current?.id !== document.id) {
    lastRead.current = {
      id: document.id,
      pages: readDocumentText(documentPath(document), document.mimeType).then(
        ({pages}) => pages,
      ),
    };
  }
  return lastRead.current.pages;
}

/** The cited part as the search saved it, for a document without its file. */
async function readSaved({id, page, charStart = 0}: Place): Promise<string> {
  const chunks = await documentRepository.readAllChunks(id);
  // Parts overlap: the last one that starts there or before is the cited one.
  const cited = chunks
    .filter(
      chunk =>
        chunk.page === page &&
        chunk.charStart <= charStart &&
        chunk.charEnd > charStart,
    )
    .pop();
  return cited?.text ?? '';
}

/** The way back to the page that opened the reader. */
function useWayBack({from}: Place) {
  const {documentReader: copy} = useContext(L10nContext);
  const nav = useNavigation<NavigationProp<ParamListBase>>();
  const goBack = useCallback(() => {
    // merge keeps the search, the filter and the order of the Documents page.
    nav.navigate(from ?? ROUTES.CHAT, undefined, {merge: true});
    return true;
  }, [from, nav]);
  // On its own the back button of the phone leads to the chat from every page.
  useFocusEffect(
    useCallback(() => {
      const back = BackHandler.addEventListener('hardwareBackPress', goBack);
      return () => back.remove();
    }, [goBack]),
  );
  return {goBack, backLabel: from ? copy.backToDocuments : copy.back};
}

function BlockText({block, mark}: {block: Block; mark?: Mark}) {
  const c = useSimpleColors();
  const {start, text} = block;
  const inBlock = (place = 0) =>
    Math.min(text.length, Math.max(0, place - start));
  const from = inBlock(mark?.start);
  const to = inBlock(mark?.end);
  return (
    <Text selectable style={[sheet.text, {color: c.text}]}>
      {text.slice(0, from)}
      {from < to && (
        <Text testID="document-mark" style={{backgroundColor: c.raised}}>
          {text.slice(from, to)}
        </Text>
      )}
      {text.slice(to)}
    </Text>
  );
}

/** 1 page of text. The list draws only the blocks near the screen. */
function PageText({text, mark}: {text: string; mark?: Mark}) {
  const c = useSimpleColors();
  const {documentReader: copy} = useContext(L10nContext);
  const [blocks] = useState(() => pageBlocks(text, mark?.start));
  // How high a block is, is only known once it is drawn, so a list can't scroll
  // to one far down. This one starts at the cited part instead, and gets the
  // text before it on top while the text on the screen stays where it is.
  const [first, setFirst] = useState(() =>
    mark ? blocks.filter(({start}) => start <= mark.start).length - 1 : 0,
  );
  if (text.trim() === '') {
    return (
      <Text style={[styles.meta, styles.grow, sheet.column, {color: c.muted}]}>
        {copy.noText}
      </Text>
    );
  }
  return (
    <FlatList
      testID="document-text"
      style={styles.page}
      contentContainerStyle={sheet.column}
      scrollsChildToFocus={false}
      // Else Android detaches a row that leaves the screen, which ends a selection.
      removeClippedSubviews={false}
      data={blocks.slice(first)}
      keyExtractor={({start}) => String(start)}
      maintainVisibleContentPosition={KEEP_PLACE}
      onStartReached={() => setFirst(Math.max(0, first - BLOCKS_PER_STEP))}
      onStartReachedThreshold={2}
      renderItem={({item}) => <BlockText block={item} mark={mark} />}
    />
  );
}

function Pages({pages, place}: {pages: DocPage[]; place: Place}) {
  const c = useSimpleColors();
  const {documentReader: copy} = useContext(L10nContext);
  const cited = pages.findIndex(({page}) => page === place.page);
  const [index, setIndex] = useState(Math.max(0, cited));
  const text = pages[index]?.text ?? '';
  const {charStart: start = 0, charEnd: end = 0} = place;
  const hasMark =
    index === cited && start >= 0 && start < end && end <= text.length;
  return (
    <>
      <PageText
        key={index}
        text={text}
        mark={hasMark ? {start, end} : undefined}
      />
      {pages.length > 1 && (
        <View style={[styles.row, sheet.pager]}>
          <IconAction
            name="chevron-left"
            label={copy.previous}
            testID="document-previous"
            disabled={index === 0}
            onPress={() => setIndex(index - 1)}
          />
          <Text
            accessibilityLiveRegion="polite"
            style={[styles.meta, {color: c.text}]}>
            {t(copy.page, {page: index + 1, total: pages.length})}
          </Text>
          <IconAction
            name="chevron-right"
            label={copy.next}
            testID="document-next"
            disabled={index === pages.length - 1}
            onPress={() => setIndex(index + 1)}
          />
        </View>
      )}
    </>
  );
}

function Reader({
  place,
  lastRead,
}: {
  place: Place;
  lastRead: React.RefObject<LastRead | null>;
}) {
  const c = useSimpleColors();
  const {documentReader: copy} = useContext(L10nContext);
  const {goBack, backLabel} = useWayBack(place);
  const edges = useSafeAreaInsets();
  const {width, height} = useWindowDimensions();
  // The same place for the header as on the other pages.
  const extraSpace = width > 900 && height > 700 ? 32 : 0;
  const [title, setTitle] = useState<string | null>(null);
  /** Null while the document is being read. */
  const [content, setContent] = useState<Content | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let isCurrent = true;
    const open = async (): Promise<Content> => {
      const document = await documentRepository.getDocument(place.id);
      if (!document) {
        return {problem: 'removed'};
      }
      if (isCurrent) {
        setTitle(document.title);
      }
      try {
        return {pages: await readPages(document, lastRead)};
      } catch (error) {
        if (lastRead.current?.id === document.id) {
          lastRead.current = null;
        }
        if (!(error instanceof DocumentTextError)) {
          throw error;
        }
        const saved = await readSaved(place);
        return error.reason === 'missing'
          ? {problem: 'noFile', saved}
          : {problem: 'failed', reason: error.message, saved};
      }
    };
    open()
      .catch((): Content => ({problem: 'failed'}))
      .then(next => {
        // The user can be at another document by now.
        if (isCurrent) {
          setContent(next);
        }
      });
    return () => {
      isCurrent = false;
    };
  }, [attempt, lastRead, place]);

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
      <View style={styles.header}>
        <IconAction
          name="arrow-left"
          label={backLabel}
          testID="document-back"
          onPress={goBack}
        />
        <Text
          numberOfLines={2}
          accessibilityRole="header"
          style={[styles.heading, styles.grow, {color: c.text}]}>
          {title ?? copy.title}
        </Text>
      </View>
      {content === null ? (
        <ActivityIndicator
          accessibilityLabel={copy.opening}
          color={c.accent}
          style={styles.column}
        />
      ) : 'pages' in content ? (
        <Pages pages={content.pages} place={place} />
      ) : (
        <>
          <View style={styles.column}>
            <Text
              accessibilityRole="alert"
              style={[styles.meta, {color: c.text}]}>
              {content.reason || copy[content.problem]}
            </Text>
            {content.problem === 'removed' && (
              <Action
                primary
                label={backLabel}
                testID="document-leave"
                onPress={goBack}
              />
            )}
            {content.problem === 'failed' && (
              <Action
                primary
                label={copy.tryAgain}
                testID="document-again"
                onPress={() => {
                  setContent(null);
                  setAttempt(attempt + 1);
                }}
              />
            )}
            {content.saved ? (
              <Text style={[styles.meta, {color: c.muted}]}>
                {copy.citedPart}
              </Text>
            ) : null}
          </View>
          {content.saved ? (
            <PageText
              text={content.saved}
              mark={{start: 0, end: content.saved.length}}
            />
          ) : null}
        </>
      )}
    </View>
  );
}

/**
 * Shows the text of a document: from its 1st page, or at the place that an
 * answer is based on. Leads back to the page that opened it.
 */
export function SimpleDocumentReader() {
  const {params} = useRoute<RouteProp<RootDrawerParamList, 'Document'>>();
  const lastRead = useRef<LastRead | null>(null);
  // This page stays mounted. Each tap on a citation brings new params, so also
  // the same one opens at its place again.
  const [visit, setVisit] = useState({params, count: 0});
  if (visit.params !== params) {
    setVisit({params, count: visit.count + 1});
  }
  return <Reader key={visit.count} place={visit.params} lastRead={lastRead} />;
}

const sheet = StyleSheet.create({
  column: {
    width: '100%',
    maxWidth: 760,
    alignSelf: 'center',
    padding: 16,
    paddingBottom: 24,
  },
  text: {fontSize: 17, lineHeight: 26},
  pager: {justifyContent: 'center'},
});
