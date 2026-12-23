import React from 'react';
import {BackHandler, StyleSheet, Text} from 'react-native';
import {createDrawerNavigator} from '@react-navigation/drawer';
import {
  CommonActions,
  createNavigationContainerRef,
  NavigationContainer,
} from '@react-navigation/native';

import {act, fireEvent, render} from '../../../../jest/test-utils';
import {
  documentRepository,
  type StoredDocument,
} from '../../../repositories/DocumentRepository';
import type {DocPage} from '../../../services/rag/chunk';
import {
  DocumentTextError,
  readDocumentText,
} from '../../../services/rag/documentText';
import type {StoredChunk} from '../../../services/rag/retrieve';
import {ROUTES} from '../../../utils/navigationConstants';
import type {RootDrawerParamList} from '../../../utils/types';
import {pageBlocks, SimpleDocumentReader} from '../DocumentReader';

jest.mock('../../../repositories/DocumentRepository', () => ({
  documentRepository: {getDocument: jest.fn(), readAllChunks: jest.fn()},
}));
jest.mock('../../../services/rag/documentText', () => ({
  ...jest.requireActual('../../../services/rag/documentText'),
  readDocumentText: jest.fn(),
}));

type Place = RootDrawerParamList['Document'];

const repository = jest.mocked(documentRepository);
const readText = jest.mocked(readDocumentText);

const doc = (
  id: string,
  values: Partial<StoredDocument> = {},
): StoredDocument => ({
  id,
  title: `Report ${id}`,
  filename: `Report ${id}.pdf`,
  mimeType: 'application/pdf',
  filePath: `documents/${id}.pdf`,
  pageCount: 3,
  chunkCount: 4,
  embeddingModelId: 'multilingual-e5-small',
  status: 'ready',
  createdAt: 1,
  ...values,
});
const chunk = (values: Partial<StoredChunk>): StoredChunk => ({
  docId: 'a',
  chunkIndex: 0,
  page: 1,
  charStart: 0,
  charEnd: 10,
  text: '',
  ...values,
});
const pagesOf = (...texts: string[]): DocPage[] =>
  texts.map((text, i) => ({page: i + 1, text}));
/** The place of these words on a page. */
const placeOf = (text: string, words: string) => {
  const charStart = text.indexOf(words);
  return {charStart, charEnd: charStart + words.length};
};
/** Lines that are all different, so each one can be found. */
const lines = (count: number, name = 'Line') =>
  Array.from({length: count}, (_, i) => `${name} ${i + 1} of the text.`);

const Drawer = createDrawerNavigator();
const Chat = () => <Text>The chat</Text>;
const List = () => <Text>The list of documents</Text>;

/**
 * Starts in the chat and opens the reader like a tap on a citation, or like a
 * tap on a row of the Documents page while a search is on.
 */
async function openReader(place: Place) {
  const navigation = createNavigationContainerRef<RootDrawerParamList>();
  const view = render(
    <NavigationContainer ref={navigation}>
      <Drawer.Navigator screenOptions={{headerShown: false}}>
        <Drawer.Screen name={ROUTES.CHAT} component={Chat} />
        <Drawer.Screen
          name={ROUTES.DOCUMENT}
          component={SimpleDocumentReader}
        />
        <Drawer.Screen name={ROUTES.DOCUMENTS} component={List} />
      </Drawer.Navigator>
    </NavigationContainer>,
    {withSafeArea: true},
  );
  const open = (next: Place) =>
    act(async () => navigation.navigate(ROUTES.DOCUMENT, next));
  if (place.from) {
    const list = CommonActions.navigate(place.from, {find: 'report'});
    await act(async () => navigation.dispatch(list));
  }
  await open(place);
  return {
    ...view,
    open,
    route: () => navigation.getCurrentRoute()?.name,
    address: () => navigation.getCurrentRoute()?.params,
  };
}

type View = Awaited<ReturnType<typeof openReader>>;
type Node = ReturnType<View['getByTestId']>;
const tap = (view: View, id: string) => fireEvent.press(view.getByTestId(id));
const textOf = (node: Node): string =>
  node.children
    .map(child => (typeof child === 'string' ? child : textOf(child)))
    .join('');
const marked = (view: View) =>
  view.queryAllByTestId('document-mark').map(textOf);
/** The blocks of the list, also the ones that are not drawn. */
const blocksIn = (view: View): {start: number; text: string}[] =>
  view.getByTestId('document-text').props.data;
/** What the phone reports once the text is on the screen. */
const layOut = (view: View, height: number) =>
  act(async () => {
    const list = view.getByTestId('document-text');
    fireEvent(list, 'layout', {
      nativeEvent: {layout: {x: 0, y: 0, width: 400, height: 800}},
    });
    fireEvent(list, 'contentSizeChange', 400, height);
    // The list draws more rows a moment later.
    await new Promise(resolve => setTimeout(resolve, 100));
  });

/** The back button of the phone, for a page that opens after this. */
function phoneBack() {
  type Handler = Parameters<typeof BackHandler.addEventListener>[1];
  const handlers: Handler[] = [];
  jest
    .spyOn(BackHandler, 'addEventListener')
    .mockImplementation((_, handler) => {
      handlers.unshift(handler);
      return {remove: () => handlers.splice(handlers.indexOf(handler), 1)};
    });
  const press = {type: 'hardwareBackPress', timeStamp: 1};
  return () =>
    act(() => {
      // The phone asks the newest one first, until 1 of them says yes.
      handlers.some(handler => handler(press));
    });
}

afterEach(() => jest.restoreAllMocks());
beforeEach(() => {
  jest.clearAllMocks();
  repository.getDocument.mockImplementation(async id => doc(id));
  repository.readAllChunks.mockResolvedValue([]);
  readText.mockResolvedValue({pages: pagesOf('One', 'Two', 'Three')});
});

describe('opening', () => {
  it('shows that it is opening, then the name and the text', async () => {
    let finish = (_: {pages: DocPage[]}) => {};
    readText.mockReturnValue(
      new Promise(resolve => {
        finish = resolve;
      }),
    );
    const view = await openReader({id: 'a'});
    expect(view.getByLabelText('Opening the document…')).toBeTruthy();
    expect(view.getByRole('header')).toHaveTextContent('Report a');

    await act(async () => finish({pages: pagesOf('The only page')}));
    expect(view.queryByLabelText('Opening the document…')).toBeNull();
    expect(view.getByText('The only page').props.selectable).toBe(true);
    expect(readText).toHaveBeenCalledWith(
      '/path/to/documents/documents/a.pdf',
      'application/pdf',
    );
  });

  it('opens the cited page with only the cited part marked', async () => {
    const page = 'The house is old.\nThe roof is new.\nThe garden is large.';
    readText.mockResolvedValue({pages: pagesOf('One', page, 'Three')});
    const view = await openReader({
      id: 'a',
      page: 2,
      ...placeOf(page, 'roof is new'),
    });

    expect(view.getByText('Page 2 of 3')).toBeTruthy();
    expect(marked(view)).toEqual(['roof is new']);
    const {backgroundColor} = StyleSheet.flatten(
      view.getByTestId('document-mark').props.style,
    );
    expect(backgroundColor).toBe('#A6C9E4');
  });

  it.each([
    ['ends after the page', {page: 2, charStart: 1, charEnd: 4}],
    ['starts after the page', {page: 2, charStart: 8, charEnd: 9}],
    ['is empty', {page: 2, charStart: 1, charEnd: 1}],
    ['has no end', {page: 2, charStart: 1}],
    ['starts before the page', {page: 2, charStart: -1, charEnd: 2}],
  ])('shows the page without a mark when the place %s', async (_, place) => {
    const view = await openReader({id: 'a', ...place});
    expect(view.getByText('Two')).toBeTruthy();
    expect(view.getByText('Page 2 of 3')).toBeTruthy();
    expect(marked(view)).toEqual([]);
  });

  it('shows the first page when the cited one is not there', async () => {
    const view = await openReader({id: 'a', page: 9, charStart: 0, charEnd: 2});
    expect(view.getByText('Page 1 of 3')).toBeTruthy();
    expect(marked(view)).toEqual([]);
  });

  it('says so when a page has no text', async () => {
    readText.mockResolvedValue({pages: pagesOf('One', ' \n')});
    const view = await openReader({id: 'a', page: 2});
    expect(view.getByText('This page has no text.')).toBeTruthy();
    expect(view.getByText('Page 2 of 2')).toBeTruthy();
  });
});

describe('turning pages', () => {
  it('stops at the first and the last page and reads the file once', async () => {
    const view = await openReader({id: 'a', page: 2, charStart: 0, charEnd: 3});
    tap(view, 'document-next');
    expect(view.getByText('Three')).toBeTruthy();
    expect(view.getByText('Page 3 of 3')).toBeTruthy();
    expect(view.getByTestId('document-next')).toBeDisabled();
    expect(marked(view)).toEqual([]);

    tap(view, 'document-previous');
    expect(marked(view)).toEqual(['Two']);
    expect(view.getByTestId('document-previous')).toBeEnabled();
    expect(view.getByTestId('document-next')).toBeEnabled();

    tap(view, 'document-previous');
    expect(view.getByText('Page 1 of 3')).toBeTruthy();
    expect(view.getByTestId('document-previous')).toBeDisabled();
    expect(readText).toHaveBeenCalledTimes(1);
  });

  it('has buttons of 48 with a name', async () => {
    const view = await openReader({id: 'a'});
    for (const name of ['Back to chat', 'Previous page', 'Next page']) {
      const {width, minHeight} = StyleSheet.flatten(
        view.getByLabelText(name).props.style,
      );
      expect([name, width, minHeight]).toEqual([name, 48, 48]);
    }
  });

  it('has no page control for a file of 1 page', async () => {
    readText.mockResolvedValue({pages: pagesOf('All of it')});
    const view = await openReader({id: 'a', page: 1});
    expect(view.getByText('All of it')).toBeTruthy();
    expect(view.queryByText(/^Page /)).toBeNull();
    expect(view.queryByTestId('document-next')).toBeNull();
  });

  // A page break in a Word file makes a page too: without the control the user
  // could not get to the rest of it.
  it('has the page control for a Word file with page breaks', async () => {
    repository.getDocument.mockResolvedValue(
      doc('a', {filename: 'Letter.docx', filePath: 'documents/a.docx'}),
    );
    const view = await openReader({id: 'a', page: 1});
    tap(view, 'document-next');
    expect(view.getByText('Two')).toBeTruthy();
  });
});

describe('a long page', () => {
  const text = lines(5000).join('\n');
  const words = 'Line 3000 of the text.\nLine 3001 of the text.';

  it('starts at the cited part and draws only a small part', async () => {
    readText.mockResolvedValue({pages: pagesOf(text)});
    const view = await openReader({id: 'a', page: 1, ...placeOf(text, words)});
    expect(blocksIn(view)[0].text.startsWith('Line 3000 of')).toBe(true);
    expect(marked(view)).toEqual([words]);
    expect(view.queryByText(/^Line 1 of/)).toBeNull();
    expect(view.getAllByText(/^Line \d+ of/).length).toBeLessThan(20);
  });

  it('adds the text before it on top, up to the start of the page', async () => {
    readText.mockResolvedValue({pages: pagesOf(text)});
    const view = await openReader({id: 'a', page: 1, ...placeOf(text, words)});
    const cited = blocksIn(view)[0];
    const list = view.getByTestId('document-text');
    // The phone keeps the text on the screen where it is.
    expect(list.props.maintainVisibleContentPosition).toEqual({
      minIndexForVisible: 0,
    });

    await layOut(view, 5000);
    const longer = blocksIn(view);
    expect(longer.indexOf(cited)).toBe(10);
    expect(marked(view)).toEqual([words]);

    let start = longer[0].start;
    while (start > 0) {
      act(() => view.getByTestId('document-text').props.onStartReached());
      expect(blocksIn(view)[0].start).toBeLessThan(start);
      start = blocksIn(view)[0].start;
    }
    expect(blocksIn(view)).toContain(cited);
  });

  it('starts right at a cited part that is deep in a long line', async () => {
    const line = lines(200).join(' ');
    const place = placeOf(line, 'Line 150 of the text.');
    readText.mockResolvedValue({pages: pagesOf(line)});
    const view = await openReader({id: 'a', page: 1, ...place});
    expect(blocksIn(view)[0].start).toBe(place.charStart);
    expect(marked(view)).toEqual(['Line 150 of the text.']);
  });

  it('marks a part that goes on in the next block', async () => {
    const long = lines(300).join('\n');
    const place = {charStart: 10, charEnd: long.length - 10};
    readText.mockResolvedValue({pages: pagesOf(long)});
    const view = await openReader({id: 'a', page: 1, ...place});
    expect(marked(view).length).toBeGreaterThan(1);
    // The line break between 2 blocks is not drawn.
    expect(marked(view).join('\n')).toBe(
      long.slice(place.charStart, place.charEnd),
    );
  });
});

describe('a citation while the page is still open', () => {
  const first = {id: 'a', page: 1, charStart: 0, charEnd: 3};

  it('shows the new place without reading the file again', async () => {
    const view = await openReader(first);
    expect(marked(view)).toEqual(['One']);
    await view.open({id: 'a', page: 3, charStart: 0, charEnd: 5});
    expect(view.getByText('Page 3 of 3')).toBeTruthy();
    expect(marked(view)).toEqual(['Three']);
    expect(readText).toHaveBeenCalledTimes(1);
  });

  it('goes back to the place when it is the same one', async () => {
    const view = await openReader(first);
    tap(view, 'document-next');
    expect(marked(view)).toEqual([]);
    await view.open({...first});
    expect(marked(view)).toEqual(['One']);
  });

  it('shows another document', async () => {
    const view = await openReader(first);
    readText.mockResolvedValue({pages: pagesOf('Another text')});
    await view.open({id: 'b', page: 1, charStart: 0, charEnd: 7});
    expect(view.getByRole('header')).toHaveTextContent('Report b');
    expect(marked(view)).toEqual(['Another']);
    expect(view.queryByText('One')).toBeNull();
  });

  it('drops a slow answer for the document before', async () => {
    const answers = new Map<string, (text: {pages: DocPage[]}) => void>();
    readText.mockImplementation(
      path =>
        new Promise(resolve => {
          answers.set(path.replace(/^.*\//, ''), resolve);
        }),
    );
    const view = await openReader(first);
    await view.open({id: 'b', page: 1, charStart: 0, charEnd: 3});
    await act(async () => answers.get('b.pdf')?.({pages: pagesOf('New')}));
    await act(async () => answers.get('a.pdf')?.({pages: pagesOf('Old')}));
    expect(view.getByRole('header')).toHaveTextContent('Report b');
    expect(marked(view)).toEqual(['New']);
    expect(view.queryByText('Old')).toBeNull();
  });

  it('sees that the document was deleted in the meantime', async () => {
    const view = await openReader(first);
    repository.getDocument.mockResolvedValue(null);
    await view.open({...first});
    expect(
      view.getByText('This document was removed from Mimir.'),
    ).toBeTruthy();
    expect(marked(view)).toEqual([]);
  });
});

describe('a document that cannot be shown', () => {
  it('says that it was removed and leads back to the chat', async () => {
    repository.getDocument.mockResolvedValue(null);
    const view = await openReader({id: 'a', page: 1});
    expect(
      view.getByText('This document was removed from Mimir.'),
    ).toBeTruthy();
    expect(readText).not.toHaveBeenCalled();
    tap(view, 'document-leave');
    expect(view.route()).toBe('Chat');
  });

  it('shows the saved text of the cited part when the file is gone', async () => {
    readText.mockRejectedValue(new DocumentTextError('missing'));
    repository.readAllChunks.mockResolvedValue([
      chunk({page: 1, charStart: 0, charEnd: 90, text: 'Of another page'}),
      chunk({page: 2, charStart: 0, charEnd: 60, text: 'The part before'}),
      chunk({page: 2, charStart: 50, charEnd: 90, text: 'The cited part'}),
      chunk({page: 2, charStart: 80, charEnd: 120, text: 'The part after'}),
    ]);
    const view = await openReader({
      id: 'a',
      page: 2,
      charStart: 50,
      charEnd: 90,
    });
    expect(view.getByText(/^The file .* is not on this phone\./)).toBeTruthy();
    expect(view.getByRole('header')).toHaveTextContent('Report a');
    expect(
      view.getByText('This is the part that the answer used:'),
    ).toBeTruthy();
    expect(marked(view)).toEqual(['The cited part']);
    expect(view.queryByText(/The part (before|after)/)).toBeNull();
    // Another try would not bring the file back.
    expect(view.queryByText('Try again')).toBeNull();
  });

  it('only says so when the file is gone and nothing was saved', async () => {
    readText.mockRejectedValue(new DocumentTextError('missing'));
    const view = await openReader({
      id: 'a',
      page: 1,
      charStart: 0,
      charEnd: 3,
    });
    expect(view.getByText(/is not on this phone\./)).toBeTruthy();
    expect(view.queryByText(/the answer used/)).toBeNull();
    expect(view.queryByTestId('document-text')).toBeNull();
  });

  it('says why the file cannot be read and tries again', async () => {
    readText.mockRejectedValueOnce(new DocumentTextError('tooComplex'));
    repository.readAllChunks.mockResolvedValue([
      chunk({charStart: 0, charEnd: 9, text: 'The saved text'}),
    ]);
    const view = await openReader({
      id: 'a',
      page: 1,
      charStart: 0,
      charEnd: 3,
    });
    expect(view.getByText(/too much time or memory/)).toBeTruthy();
    expect(marked(view)).toEqual(['The saved text']);

    tap(view, 'document-again');
    await act(async () => {});
    expect(marked(view)).toEqual(['One']);
    expect(view.queryByText(/too much time or memory/)).toBeNull();
    expect(readText).toHaveBeenCalledTimes(2);
  });

  it('says so when the database fails, and tries again', async () => {
    repository.getDocument.mockRejectedValueOnce(new Error('database'));
    const view = await openReader({id: 'a', page: 1});
    expect(
      view.getByText('Could not open this document. Try again.'),
    ).toBeTruthy();
    tap(view, 'document-again');
    await act(async () => {});
    expect(view.getByText('One')).toBeTruthy();
  });
});

describe('going back', () => {
  it('leads to the chat with the arrow', async () => {
    const view = await openReader({id: 'a'});
    expect(view.route()).toBe('Document');
    tap(view, 'document-back');
    expect(view.route()).toBe('Chat');
  });

  it('leads to the chat with the back button of the phone', async () => {
    const pressBack = phoneBack();
    const view = await openReader({id: 'a'});
    pressBack();
    expect(view.route()).toBe('Chat');
  });

  describe('to the Documents page, when the user came from there', () => {
    const place = {id: 'a', from: 'Documents'} as const;

    it('starts at the first page', async () => {
      const view = await openReader(place);
      expect(view.getByText('Page 1 of 3')).toBeTruthy();
      expect(marked(view)).toEqual([]);
    });

    it('works with the arrow, and the search is still on', async () => {
      const view = await openReader(place);
      expect(view.queryByLabelText('Back to chat')).toBeNull();
      fireEvent.press(view.getByLabelText('Back to documents'));
      expect(view.route()).toBe('Documents');
      expect(view.address()).toEqual({find: 'report'});
    });

    it('works with the back button of the phone', async () => {
      const pressBack = phoneBack();
      const view = await openReader(place);
      pressBack();
      expect(view.route()).toBe('Documents');
      expect(view.address()).toEqual({find: 'report'});
      // From there it leads to the chat, as on every page.
      pressBack();
      expect(view.route()).toBe('Chat');
    });

    it('works when the document was removed', async () => {
      repository.getDocument.mockResolvedValue(null);
      const view = await openReader(place);
      fireEvent.press(view.getByText('Back to documents'));
      expect(view.route()).toBe('Documents');
    });

    it('ends with the next citation', async () => {
      const pressBack = phoneBack();
      const view = await openReader(place);
      await view.open({id: 'a', page: 2, charStart: 0, charEnd: 3});
      expect(view.getByLabelText('Back to chat')).toBeTruthy();
      pressBack();
      expect(view.route()).toBe('Chat');
    });

    it('does not talk about an answer when the file is gone', async () => {
      readText.mockRejectedValue(new DocumentTextError('missing'));
      repository.readAllChunks.mockResolvedValue([chunk({text: 'The start'})]);
      const view = await openReader(place);
      expect(view.getByText(/is not on this phone\./)).toBeTruthy();
      expect(view.queryByText(/the answer used/)).toBeNull();
    });
  });
});

describe('pageBlocks', () => {
  /** The text again, with the line break that is left out between 2 blocks. */
  const joined = (text: string, blocks: ReturnType<typeof pageBlocks>) =>
    blocks
      .map(({start, text: part}, i) => {
        const next = blocks[i + 1]?.start ?? text.length;
        const gap = text.slice(start + part.length, next);
        expect(['', '\n']).toContain(gap);
        return part + gap;
      })
      .join('');

  it.each([
    ['short lines', lines(300).join('\n')],
    ['blank lines', lines(300).join('\n\n\n') + '\n'],
    ['only line breaks', '\n'.repeat(4500)],
    ['1 long line', lines(300).join(' ')],
    ['no spaces', 'x'.repeat(4500)],
    ['emojis', 'y' + '😀'.repeat(1500)],
    ['short and long lines', `a\n${'b'.repeat(2500)}\n${'c '.repeat(1500)}\nd`],
  ])('loses nothing of a text with %s', (_, text) => {
    for (const markStart of [0, 1, 700, 2001, text.length - 1]) {
      const blocks = pageBlocks(text, markStart);
      expect(joined(text, blocks)).toBe(text);
      for (const {text: part} of blocks) {
        expect(part.length).toBeLessThanOrEqual(2000);
        // Never half an emoji.
        expect(part).not.toMatch(/^[\udc00-\udfff]|[\ud800-\udbff]$/);
      }
    }
  });

  it('starts a block at the line of the cited part', () => {
    const text = lines(100).join('\n');
    const {charStart} = placeOf(text, '50 of the text');
    expect(pageBlocks(text, charStart).map(({start}) => start)).toContain(
      text.indexOf('Line 50 of'),
    );
  });

  it('starts a block at a cited part that is deep in a long line', () => {
    const text = lines(40).join(' ');
    const {charStart} = placeOf(text, 'Line 30 of');
    expect(pageBlocks(text, charStart).map(({start}) => start)).toContain(
      charStart,
    );
  });

  it('cuts a line of 2,000,000 characters into 1,000 blocks', () => {
    const blocks = pageBlocks('x'.repeat(2_000_000), 1_000_000);
    expect(blocks.length).toBe(1000);
  });
});
