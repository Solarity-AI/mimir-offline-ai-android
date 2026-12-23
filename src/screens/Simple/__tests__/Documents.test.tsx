import React from 'react';
import {Alert, BackHandler, StyleSheet, Text} from 'react-native';
import {runInAction} from 'mobx';
import DeviceInfo from 'react-native-device-info';
import {createDrawerNavigator} from '@react-navigation/drawer';
import {pick} from '@react-native-documents/picker';

import {act, fireEvent, render, waitFor} from '../../../../jest/test-utils';
import type {StoredDocument} from '../../../repositories/DocumentRepository';
import {DocumentTextError} from '../../../services/rag/documentText';
import {EmbeddingMemoryError} from '../../../services/rag/embed';
import {EmptyDocumentError} from '../../../services/rag/indexer';
import {documentStore} from '../../../store';
import {SimpleDocuments} from '../Documents';

jest.mock('@react-native-documents/picker', () => ({
  pick: jest.fn(),
  types: {pdf: 'application/pdf', docx: 'docx'},
  errorCodes: {OPERATION_CANCELED: 'canceled', IN_PROGRESS: 'busy'},
  isErrorWithCode: (error: {code?: string}) => Boolean(error?.code),
}));

const store = jest.mocked(documentStore);
const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});

const doc = (
  id: string,
  values: Partial<StoredDocument> = {},
): StoredDocument => ({
  id,
  title: `Report ${id}`,
  filename: `Report ${id}.pdf`,
  mimeType: 'application/pdf',
  filePath: `documents/${id}.pdf`,
  pageCount: 12,
  chunkCount: 40,
  embeddingModelId: 'multilingual-e5-small',
  status: 'ready',
  createdAt: new Date(2026, 11, 23, 12).getTime(),
  ...values,
});
/** `count` documents, newest first: the highest number is the newest. */
const docs = (count: number) =>
  Array.from({length: count}, (_, i) => doc(String(count - i)));

const Drawer = createDrawerNavigator();
let address: Record<string, unknown> | undefined;
/** Leads to another page of the app, or back to this one. */
let go: (page: string) => void;
/** The document that the reader got, and where it leads back to. */
let opened: unknown;
const Reader = ({route}: {route: {params?: object}}) => {
  opened = route.params;
  return null;
};

const Chat = () => <Text>Conversation</Text>;

async function openPage(initialParams?: Record<string, string>) {
  const Page = ({
    route,
    navigation,
  }: {
    route: {params?: object};
    navigation: {navigate: typeof go};
  }) => {
    address = route.params as typeof address;
    go = navigation.navigate;
    return <SimpleDocuments />;
  };
  const view = render(
    <Drawer.Navigator screenOptions={{headerShown: false}}>
      <Drawer.Screen
        name="Documents"
        component={Page}
        initialParams={initialParams}
      />
      <Drawer.Screen name="Document" component={Reader} />
      <Drawer.Screen name="Chat" component={Chat} />
    </Drawer.Navigator>,
    {withSafeArea: true, withNavigation: true},
  );
  await act(async () => {});
  return view;
}

type View = Awaited<ReturnType<typeof openPage>>;
const tap = (view: View, id: string) => fireEvent.press(view.getByTestId(id));
const rows = (view: View) =>
  view
    .queryAllByTestId(/^document-(?!delete-|again-)/)
    .map(row => row.props.testID.replace('document-', ''));
/** Answers the last question with its last button. */
const confirm = () =>
  act(async () => {
    await alert.mock.calls.at(-1)?.[2]?.at(-1)?.onPress?.();
  });

beforeEach(() => {
  jest.clearAllMocks();
  opened = undefined;
  jest.mocked(DeviceInfo.getFreeDiskStorage).mockResolvedValue(12e9);
  store.open.mockResolvedValue(undefined);
  store.deleteDocuments.mockResolvedValue(undefined);
  store.deleteSearchModel.mockResolvedValue(undefined);
  store.importFiles.mockResolvedValue(undefined);
  runInAction(() => {
    store.documents = [];
    store.isLoaded = true;
    store.searchModelState = 'ready';
    store.downloadProgress = 0;
    store.downloadError = null;
    store.progress.clear();
    store.errors.clear();
    store.failedImports = [];
  });
});

describe('opening', () => {
  it('reads the documents and shows no list before that', async () => {
    runInAction(() => {
      store.isLoaded = false;
    });
    const view = await openPage();
    expect(store.open).toHaveBeenCalledTimes(1);
    expect(view.queryByText('No documents yet.')).toBeNull();

    act(() =>
      runInAction(() => {
        store.isLoaded = true;
      }),
    );
    expect(view.getByText('No documents yet.')).toBeTruthy();
  });

  it('says so when they cannot be read, and tries again', async () => {
    runInAction(() => {
      store.isLoaded = false;
    });
    store.open.mockRejectedValueOnce(new Error('database'));
    const view = await openPage();
    await view.findByText('Could not read your documents. Try again.');

    tap(view, 'documents-open-again');
    expect(store.open).toHaveBeenCalledTimes(2);
    expect(
      view.queryByText('Could not read your documents. Try again.'),
    ).toBeNull();
  });

  it('shows a document that failed for a question since the last visit', async () => {
    runInAction(() => {
      store.documents = [doc('1')];
    });
    const view = await openPage();
    expect(view.getByLabelText('Ready')).toBeTruthy();
    await act(async () => go('Chat'));
    store.open.mockImplementation(async () =>
      runInAction(() => {
        store.documents = [doc('1', {status: 'failed'})];
      }),
    );
    await act(async () => go('Documents'));
    expect(view.getByText(/^Could not prepare this/)).toBeTruthy();
    expect(view.queryByLabelText('Ready')).toBeNull();
    expect(store.open).toHaveBeenCalledTimes(2);
  });
});

describe('search model', () => {
  it('is the 1st thing to get, and says its size and the free storage', async () => {
    runInAction(() => {
      store.searchModelState = 'missing';
    });
    const view = await openPage();
    await view.findByText('Download 132 MB · 12.0 GB free');
    expect(view.queryByTestId('documents-add')).toBeNull();

    tap(view, 'search-model-download');
    expect(store.downloadSearchModel).toHaveBeenCalledTimes(1);
  });

  it('cannot be downloaded without enough storage', async () => {
    jest.mocked(DeviceInfo.getFreeDiskStorage).mockResolvedValue(1e8);
    runInAction(() => {
      store.searchModelState = 'missing';
    });
    const view = await openPage();
    await view.findByText(/^Not enough storage: needs /);
    tap(view, 'search-model-download');
    expect(store.downloadSearchModel).not.toHaveBeenCalled();
  });

  it('shows how far the download is, and stops it', async () => {
    runInAction(() => {
      store.searchModelState = 'downloading';
      store.downloadProgress = 42.7;
    });
    const view = await openPage();
    expect(view.getByText('Downloading search model · 42%')).toBeTruthy();
    expect(view.getByText(/^Without a connection it waits/)).toBeTruthy();
    tap(view, 'search-model-cancel');
    expect(store.cancelDownload).toHaveBeenCalledTimes(1);
  });

  it('offers the download again after an error', async () => {
    runInAction(() => {
      store.searchModelState = 'missing';
      store.downloadError = new Error('HTTP 503') as never;
    });
    const view = await openPage();
    expect(
      view.getByText(
        'The download stopped. Check your connection and try again.',
      ),
    ).toBeTruthy();
    expect(view.queryByText(/503/)).toBeNull();
    expect(view.getByTestId('search-model-download')).toBeTruthy();
  });

  it('keeps the documents in reach when it is not on the phone', async () => {
    runInAction(() => {
      store.searchModelState = 'missing';
      store.documents = [
        doc('1', {status: 'indexing', pageCount: 0}),
        doc('2'),
      ];
    });
    const view = await openPage();
    expect(
      view.getByText('Not ready yet. It needs the search model.'),
    ).toBeTruthy();
    expect(view.queryByLabelText('Ready')).toBeNull();
    expect(view.queryByTestId('document-again-1')).toBeNull();
    expect(view.getByTestId('document-delete-1')).toBeTruthy();
  });

  it('can be deleted to free its storage, after a question', async () => {
    const view = await openPage();
    tap(view, 'search-model-delete');
    expect(alert).toHaveBeenLastCalledWith(
      'Delete the search model?',
      expect.stringContaining('(132 MB)'),
      expect.any(Array),
    );
    expect(store.deleteSearchModel).not.toHaveBeenCalled();
    await confirm();
    expect(store.deleteSearchModel).toHaveBeenCalledTimes(1);
  });

  it('stays while it prepares a document', async () => {
    runInAction(() => {
      store.documents = [doc('1', {status: 'indexing'})];
      store.progress.set('1', 0.5);
    });
    const view = await openPage();
    tap(view, 'search-model-delete');
    expect(alert).not.toHaveBeenCalled();
  });
});

describe('adding documents', () => {
  it('hands over all picked files', async () => {
    jest.mocked(pick).mockResolvedValue([
      {uri: 'content://1', name: 'Plan.pdf', type: 'application/pdf'},
      {uri: 'content://2', name: null, type: null},
    ] as never);
    const view = await openPage();
    await act(async () => tap(view, 'documents-add'));
    expect(pick).toHaveBeenCalledWith(
      expect.objectContaining({allowMultiSelection: true}),
    );
    expect(store.importFiles).toHaveBeenCalledWith([
      {uri: 'content://1', name: 'Plan.pdf', mimeType: 'application/pdf'},
      {uri: 'content://2', name: 'Unnamed file', mimeType: ''},
    ]);
  });

  it('says nothing when the user closes the picker', async () => {
    jest.mocked(pick).mockRejectedValue({code: 'canceled'});
    const view = await openPage();
    await act(async () => tap(view, 'documents-add'));
    expect(alert).not.toHaveBeenCalled();
    expect(store.importFiles).not.toHaveBeenCalled();
  });

  it('says so when the picker does not open', async () => {
    jest.mocked(pick).mockRejectedValue(new Error('no activity'));
    const view = await openPage();
    await act(async () => tap(view, 'documents-add'));
    expect(alert).toHaveBeenCalledWith(
      'Could not open the file picker. Try again.',
    );
  });

  it('names the files that were not added, and why', async () => {
    runInAction(() => {
      store.failedImports = [
        {name: 'Locked.pdf', error: new DocumentTextError('protected')},
        {name: 'Big.pdf', error: new Error('ENOSPC')},
        ...['3', '4', '5', '6', '7'].map(n => ({
          name: `${n}.txt`,
          error: new EmptyDocumentError('This file has no text.'),
        })),
      ];
    });
    const view = await openPage();
    expect(view.getByText('7 files were not added')).toBeTruthy();
    expect(view.queryByText(/Locked\.pdf/)).toBeNull();
    tap(view, 'failed-imports');
    expect(
      view.getByText(
        'Locked.pdf: This file is locked. Save a copy without a password, then pick that copy.',
      ),
    ).toBeTruthy();
    expect(
      view.getByText(/^Big\.pdf: Could not add this file\. Check/),
    ).toBeTruthy();
    expect(view.queryByText(/^6\.txt/)).toBeNull();
    expect(view.getByText('and 2 more')).toBeTruthy();

    tap(view, 'failed-imports-dismiss');
    expect(store.clearFailedImports).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['ENOENT', "ENOENT: No such file, open 'content://1'", /cloud drive/],
    ['RNFS', 'Software caused connection abort', /cloud drive/],
    ['RNFS', 'write failed: ENOSPC (No space left)', /free storage/],
  ])(
    'says what to do after the error %s, %s',
    async (code, message, advice) => {
      runInAction(() => {
        store.failedImports = [
          {name: 'Plan.pdf', error: Object.assign(new Error(message), {code})},
        ];
      });
      const view = await openPage();
      tap(view, 'failed-imports');
      expect(view.getByText(advice)).toBeTruthy();
    },
  );
});

describe('a document', () => {
  it.each([
    [doc('1'), 'PDF · 12 pages · 2026-12-23'],
    [doc('1', {pageCount: 1}), 'PDF · 1 page · 2026-12-23'],
    [doc('1', {filename: 'a.DOCX', pageCount: 1}), 'Word · 2026-12-23'],
    [doc('1', {filename: 'a.md', pageCount: 1}), 'Markdown · 2026-12-23'],
    [
      doc('1', {filename: 'notes', mimeType: 'text/plain', pageCount: 1}),
      'Text · 2026-12-23',
    ],
  ])('shows its facts (%#)', async (document, facts) => {
    runInAction(() => {
      store.documents = [document];
    });
    const view = await openPage();
    expect(view.getByText('Report 1')).toBeTruthy();
    expect(view.getByText(facts)).toBeTruthy();
    expect(view.getByLabelText('Ready')).toBeTruthy();
    expect(view.queryByTestId('documents-search')).toBeNull();
  });

  it('shows how far it is', async () => {
    runInAction(() => {
      store.documents = [doc('1', {status: 'indexing'})];
      store.progress.set('1', 0.25);
    });
    const view = await openPage();
    expect(view.getByText('Preparing · 25%')).toBeTruthy();
    expect(view.queryByLabelText('Ready')).toBeNull();
    expect(view.queryByTestId('document-again-1')).toBeNull();
  });

  it.each([
    ['its own reason', new DocumentTextError('missing'), /no longer there/],
    [
      'too little memory',
      new EmbeddingMemoryError('exceeds budget', {} as never),
      /^Not enough free memory\. Close other apps/,
    ],
    ['another error', new Error('SIGABRT'), /^Could not prepare this/],
    ['an error before the last start', undefined, /^Could not prepare this/],
  ])('says why it failed and tries again: %s', async (_, error, text) => {
    runInAction(() => {
      store.documents = [doc('1', {status: 'failed'})];
      if (error) {
        store.errors.set('1', error);
      }
    });
    const view = await openPage();
    expect(view.getByText(text)).toBeTruthy();
    tap(view, 'document-again-1');
    expect(store.prepareAgain).toHaveBeenCalledWith('1');
  });

  it('is deleted after a question, and an error is not silent', async () => {
    runInAction(() => {
      store.documents = [doc('1'), doc('2')];
    });
    store.deleteDocuments.mockRejectedValue(new Error('busy'));
    const view = await openPage();
    tap(view, 'document-delete-2');
    expect(alert.mock.calls[0][0]).toBe('Delete Report 2?');
    expect(store.deleteDocuments).not.toHaveBeenCalled();
    await confirm();
    expect(store.deleteDocuments).toHaveBeenCalledWith(['2']);
    await waitFor(() =>
      expect(alert).toHaveBeenLastCalledWith(
        'Could not delete everything. Try again.',
      ),
    );
  });
});

describe('a tap on a document', () => {
  it('opens it to read, also without the search model', async () => {
    runInAction(() => {
      store.searchModelState = 'missing';
      store.documents = [doc('1'), doc('2')];
    });
    const view = await openPage();
    fireEvent.press(view.getByText('Report 2'));
    expect(opened).toEqual({id: '2', from: 'Documents'});
  });

  it('has a place of 48 or more that leaves the bin alone', async () => {
    runInAction(() => {
      store.documents = [doc('1')];
    });
    const view = await openPage();
    const place = view.getByTestId('open-document-1');
    expect(StyleSheet.flatten(place.props.style).minHeight).toBe(48);
    tap(view, 'document-delete-1');
    expect(alert).toHaveBeenCalledTimes(1);
    expect(opened).toBeUndefined();
  });

  it.each([
    ['is being prepared', 'indexing', 0.25],
    ['is prepared again', 'ready', 0],
    ['waits for the search model', 'indexing', undefined],
    ['failed', 'failed', undefined],
  ] as const)('does nothing while it %s', async (_, status, done) => {
    runInAction(() => {
      store.documents = [doc('1', {status})];
      if (done !== undefined) {
        store.progress.set('1', done);
      }
    });
    const view = await openPage();
    fireEvent.press(view.getByText('Report 1'));
    expect(view.queryByTestId('open-document-1')).toBeNull();
    expect(opened).toBeUndefined();
  });

  it('chooses it while the user is choosing', async () => {
    runInAction(() => {
      store.documents = docs(6);
    });
    const view = await openPage();
    tap(view, 'documents-choose');
    fireEvent.press(view.getByText('Report 3'));
    expect(view.getByText('Delete (1)')).toBeTruthy();
    expect(opened).toBeUndefined();
  });
});

describe('a long list', () => {
  it('shows 20 documents at a time', async () => {
    runInAction(() => {
      store.documents = docs(45);
    });
    const view = await openPage();
    expect(view.getByText('45 of 45')).toBeTruthy();
    expect(rows(view)).toHaveLength(20);
    tap(view, 'documents-more');
    expect(rows(view)).toHaveLength(40);
    tap(view, 'documents-more');
    expect(rows(view)).toHaveLength(45);
    expect(view.queryByTestId('documents-more')).toBeNull();
  });

  it('finds, filters and sorts, and keeps that in the address', async () => {
    runInAction(() => {
      store.documents = docs(12).map(document =>
        document.id === '10' ? {...document, status: 'failed'} : document,
      );
    });
    const view = await openPage();
    fireEvent.changeText(view.getByTestId('documents-search'), 'REPORT 1');
    expect(rows(view)).toEqual(['12', '11', '10', '1']);
    expect(view.getByText('4 of 12')).toBeTruthy();

    tap(view, 'documents-sort');
    expect(rows(view)).toEqual(['1', '10', '11', '12']);

    fireEvent.press(view.getByText('Not ready'));
    expect(rows(view)).toEqual(['10']);
    expect(address).toEqual({find: 'REPORT 1', sort: 'name', state: 'open'});

    fireEvent.press(view.getByText('Ready'));
    expect(rows(view)).toEqual(['1', '11', '12']);

    // The same chip switches the filter off again.
    fireEvent.press(view.getByText('Ready'));
    tap(view, 'documents-sort');
    expect(rows(view)).toEqual(['12', '11', '10', '1']);
    expect(address?.state).toBeUndefined();

    tap(view, 'documents-search-clear');
    expect(rows(view)).toHaveLength(12);
    expect(view.queryByTestId('documents-search-clear')).toBeNull();
  });

  it.each([
    ['istanbul', 'İSTANBUL teklif.pdf'],
    ['İstanbul', 'istanbul.pdf'],
    ['ışık', 'IŞIK.pdf'],
    ['resume', 'Résumé.pdf'],
  ])('finds with %s the file %s', async (find, filename) => {
    runInAction(() => {
      store.documents = [...docs(5), doc('6', {filename})];
    });
    const view = await openPage();
    fireEvent.changeText(view.getByTestId('documents-search'), find);
    expect(rows(view)).toEqual(['6']);
  });

  it('starts from the address, and offers the way back without a match', async () => {
    runInAction(() => {
      store.documents = docs(6);
    });
    const view = await openPage({find: 'nothing', state: 'ready'});
    expect(rows(view)).toEqual([]);
    expect(view.getByText('No document fits.')).toBeTruthy();
    tap(view, 'documents-show-all');
    expect(rows(view)).toHaveLength(6);
  });

  it('ignores the address when the list is short', async () => {
    runInAction(() => {
      store.documents = docs(5);
    });
    const view = await openPage({find: 'nothing', state: 'open'});
    expect(rows(view)).toHaveLength(5);
  });

  it('counts a document that is prepared again as not ready', async () => {
    runInAction(() => {
      store.documents = docs(6);
      store.progress.set('3', 0);
    });
    const view = await openPage({state: 'open'});
    expect(rows(view)).toEqual(['3']);
  });

  it('deletes only the chosen documents that the filter shows', async () => {
    runInAction(() => {
      store.documents = docs(12);
    });
    const view = await openPage();
    tap(view, 'documents-choose');
    // 1 filled button at a time: the one that deletes.
    expect(view.queryByTestId('documents-add')).toBeNull();
    tap(view, 'documents-delete');
    expect(alert).not.toHaveBeenCalled();

    tap(view, 'document-12');
    tap(view, 'document-7');
    tap(view, 'document-5');
    tap(view, 'document-5');
    expect(view.getByText('Delete (2)')).toBeTruthy();
    fireEvent.changeText(view.getByTestId('documents-search'), 'report 1');
    expect(view.getByText('Delete (1)')).toBeTruthy();

    tap(view, 'documents-choose-all');
    expect(view.getByText('Delete (4)')).toBeTruthy();
    tap(view, 'documents-delete');
    expect(alert.mock.calls[0][0]).toBe('Delete 4 documents?');
    expect(alert.mock.calls[0][1]).toMatch(/^Mimir deletes its copies/);
    await confirm();
    expect(store.deleteDocuments).toHaveBeenCalledWith(['12', '11', '10', '1']);
    expect(view.getByTestId('documents-choose')).toBeTruthy();
  });

  it('asks about the chosen documents that are ready', async () => {
    runInAction(() => {
      store.documents = docs(6);
      store.searchable = store.documents.slice(1);
    });
    const view = await openPage();
    tap(view, 'documents-choose');
    tap(view, 'document-6');
    tap(view, 'documents-ask-chosen');
    expect(store.setAsking).not.toHaveBeenCalled();
    tap(view, 'document-4');
    tap(view, 'documents-ask-chosen');
    expect(store.setAsking).toHaveBeenCalledWith(['4']);
    await view.findByText('Conversation');
  });

  it('says while choosing which documents are not ready', async () => {
    runInAction(() => {
      store.documents = docs(6);
      store.documents[0] = doc('6', {status: 'failed'});
      store.progress.set('5', 0.35);
    });
    const view = await openPage();
    tap(view, 'documents-choose');
    expect(view.getByText('Not ready · PDF · 12 pages')).toBeTruthy();
    expect(view.getByText('Preparing · PDF · 12 pages')).toBeTruthy();
    expect(view.getAllByText('PDF · 12 pages · 2026-12-23')).toHaveLength(4);
    expect(view.getAllByLabelText('Ready')).toHaveLength(4);
  });

  it('stops choosing with the back button of the phone, and stays', async () => {
    const listen = jest.spyOn(BackHandler, 'addEventListener');
    runInAction(() => {
      store.documents = docs(6);
    });
    const view = await openPage();
    const before = listen.mock.calls.length;
    tap(view, 'documents-choose');
    expect(listen).toHaveBeenCalledTimes(before + 1);
    act(() => {
      expect(listen.mock.calls[before][1]({} as never)).toBe(true);
    });
    expect(view.getByTestId('documents-choose')).toBeTruthy();
  });

  it('stops choosing when the user leaves the page', async () => {
    runInAction(() => {
      store.documents = docs(6);
    });
    const view = await openPage();
    tap(view, 'documents-choose');
    tap(view, 'document-3');
    expect(view.getByText('Delete (1)')).toBeTruthy();
    await act(async () => go('Chat'));
    await act(async () => go('Documents'));
    expect(view.getByTestId('documents-choose')).toBeTruthy();
    expect(view.queryByText('Delete (1)')).toBeNull();
  });

  it('gives the other buttons back when nothing is chosen any more', async () => {
    runInAction(() => {
      store.documents = docs(6);
    });
    const view = await openPage();
    tap(view, 'documents-choose');
    expect(view.queryByTestId('document-delete-1')).toBeNull();
    tap(view, 'documents-choose-end');
    expect(view.getByTestId('documents-add')).toBeTruthy();
    expect(view.getByTestId('document-delete-1')).toBeTruthy();

    // A list that gets short in the meantime has nothing to choose with.
    tap(view, 'documents-choose');
    act(() =>
      runInAction(() => {
        store.documents = docs(5);
      }),
    );
    expect(view.queryByTestId('documents-choose-end')).toBeNull();
    expect(view.getByTestId('documents-add')).toBeTruthy();
  });
});
