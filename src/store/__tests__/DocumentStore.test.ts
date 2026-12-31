import * as RNFS from '@dr.pogodin/react-native-fs';

import {
  documentRepository,
  type StoredDocument,
} from '../../repositories/DocumentRepository';
import {
  DownloadCancelledError,
  downloadManager,
} from '../../services/downloads';
import type {DownloadEventCallbacks} from '../../services/downloads';
import {
  documentIndexer,
  type PickedDocument,
  type SkippedDocument,
} from '../../services/rag';
import {EmbeddingMemoryError} from '../../services/rag/embed';
import {getSearchModel, searchModelFile} from '../../services/rag/searchModel';
import {acquireKeepAwake} from '../../utils/keepAwake';
import {DocumentStore, type PromptRoom} from '../DocumentStore';

jest.mock('../../repositories/DocumentRepository', () => ({
  documentRepository: {getDocuments: jest.fn()},
}));
jest.mock('../../services/rag', () => ({
  documentIndexer: {
    findChunks: jest.fn(),
    importDocument: jest.fn(),
    indexDocument: jest.fn(),
    deleteDocument: jest.fn(),
    deleteLeftovers: jest.fn(),
  },
}));
jest.mock('../../services/downloads', () => ({
  DownloadCancelledError: class extends Error {},
  downloadManager: {
    setCallbacksFor: jest.fn(),
    isDownloading: jest.fn(),
    getDownloadProgress: jest.fn(),
    startDownload: jest.fn(),
    cancelDownload: jest.fn(),
    syncWithActiveDownloads: jest.fn(),
  },
}));

const indexer = jest.mocked(documentIndexer);
const downloads = jest.mocked(downloadManager);

const row = (
  id: string,
  status: StoredDocument['status'] = 'ready',
): StoredDocument => ({
  id,
  title: id,
  filename: `${id}.pdf`,
  mimeType: 'application/pdf',
  filePath: `documents/${id}.pdf`,
  pageCount: 1,
  chunkCount: 1,
  embeddingModelId: 'multilingual-e5-small',
  status,
  createdAt: 1,
});
const file = (name: string): PickedDocument => ({
  uri: `content://${name}`,
  name,
  mimeType: 'application/pdf',
});

/** A promise that the test ends. */
function hold<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return {promise, resolve, reject};
}
const settle = () => new Promise(resolve => setImmediate(resolve));

describe('DocumentStore', () => {
  /** What the database holds, newest first. */
  let rows: StoredDocument[];
  let isOnPhone: boolean;
  let isDownloading: boolean;
  let events: Required<DownloadEventCallbacks>;
  let store: DocumentStore;
  const letScreenSleep = jest.fn();

  const setStatus = (id: string, status: StoredDocument['status']) => {
    rows = rows.map(item => (item.id === id ? {...item, status} : item));
  };

  beforeEach(() => {
    jest.resetAllMocks();
    rows = [];
    isOnPhone = true;
    isDownloading = false;
    jest.mocked(acquireKeepAwake).mockReturnValue(letScreenSleep);
    jest.mocked(RNFS.exists).mockImplementation(async () => isOnPhone);
    jest
      .mocked(documentRepository.getDocuments)
      .mockImplementation(async () => rows);
    downloads.isDownloading.mockImplementation(() => isDownloading);
    downloads.startDownload.mockImplementation(async () => {
      isDownloading = true;
    });
    downloads.cancelDownload.mockImplementation(async () => {
      isDownloading = false;
    });
    indexer.indexDocument.mockImplementation(async id => {
      setStatus(id, 'ready');
      return true;
    });
    indexer.deleteDocument.mockImplementation(async id => {
      rows = rows.filter(item => item.id !== id);
    });
    indexer.deleteLeftovers.mockResolvedValue(undefined);
    store = new DocumentStore();
    const [[id, callbacks]] = downloads.setCallbacksFor.mock.calls;
    expect(id).toBe(searchModelFile.id);
    events = callbacks as Required<DownloadEventCallbacks>;
  });

  describe('search model', () => {
    it.each([
      [true, 'ready'],
      [false, 'missing'],
    ])('on the phone: %s, so it is %s', async (onPhone, state) => {
      isOnPhone = onPhone;
      expect(store.searchModelState).toBe('checking');
      await store.open();
      expect(store.searchModelState).toBe(state);
    });

    it('is downloaded 1 time, from the pinned file', async () => {
      isOnPhone = false;
      await store.open();
      await Promise.all([
        store.downloadSearchModel(),
        store.downloadSearchModel(),
      ]);

      expect(downloads.startDownload.mock.calls).toEqual([
        [searchModelFile, getSearchModel().modelPath],
      ]);
      const {downloadUrl, hfModelFile, size} = searchModelFile;
      expect(downloadUrl).toMatch(/\/resolve\/[0-9a-f]{40}\/.+\.gguf$/);
      expect(hfModelFile?.lfs?.oid).toMatch(/^[0-9a-f]{64}$/);
      expect(hfModelFile).toMatchObject({pinned: true, size, lfs: {size}});

      events.onProgress('', {progress: 40} as any);
      expect(store.searchModelState).toBe('downloading');
      expect(store.downloadProgress).toBe(40);
      isDownloading = false;
      events.onComplete('');
      expect(store.searchModelState).toBe('ready');
    });

    it('finds a download that went on while the app was closed', async () => {
      isOnPhone = false;
      rows = [row('waiting', 'indexing')];
      downloads.syncWithActiveDownloads.mockImplementation(async models => {
        expect(models).toEqual([searchModelFile]);
        isDownloading = true;
      });
      downloads.getDownloadProgress.mockReturnValue(30);
      await store.open();
      expect(store.searchModelState).toBe('downloading');
      expect(store.downloadProgress).toBe(30);
      expect(indexer.indexDocument).not.toHaveBeenCalled();

      isDownloading = false;
      events.onComplete('');
      await settle();
      expect(store.documents).toEqual([row('waiting')]);
    });

    it('says why a download ended, until the next try', async () => {
      isOnPhone = false;
      await store.open();
      const noSpace = new Error('Not enough storage');
      downloads.startDownload.mockRejectedValueOnce(noSpace);
      await store.downloadSearchModel();
      expect(store.searchModelState).toBe('missing');
      expect(store.downloadError).toBe(noSpace);

      await store.downloadSearchModel();
      expect(store.downloadError).toBeNull();
      const noNetwork = new Error('No network');
      isDownloading = false;
      events.onError('', noNetwork);
      expect(store.searchModelState).toBe('missing');
      expect(store.downloadError).toBe(noNetwork);
    });

    it('is deleted with its file, and can be downloaded again', async () => {
      await store.open();
      events.onProgress('', {progress: 100} as any);
      await store.deleteSearchModel();
      expect(RNFS.unlink).toHaveBeenCalledWith(getSearchModel().modelPath);
      expect(store.searchModelState).toBe('missing');

      await store.downloadSearchModel();
      expect(store.searchModelState).toBe('downloading');
      expect(store.downloadProgress).toBe(0);
    });

    it('is still there when its file cannot be deleted', async () => {
      await store.open();
      jest.mocked(RNFS.unlink).mockRejectedValueOnce(new Error('busy'));
      await expect(store.deleteSearchModel()).rejects.toThrow('busy');
      expect(store.searchModelState).toBe('ready');
    });

    it('is gone when its file already is', async () => {
      await store.open();
      isOnPhone = false;
      await store.deleteSearchModel();
      expect(RNFS.unlink).not.toHaveBeenCalled();
      expect(store.searchModelState).toBe('missing');
    });

    it('shows no error for a download that the user stops', async () => {
      isOnPhone = false;
      await store.open();
      await store.downloadSearchModel();
      await store.cancelDownload();
      expect(store.searchModelState).toBe('missing');
      expect(store.downloadError).toBeNull();

      // Stopped while it was still starting: the start itself says so.
      const start = hold();
      isDownloading = true;
      downloads.startDownload.mockReturnValueOnce(start.promise);
      downloads.cancelDownload.mockResolvedValueOnce(undefined);
      const starting = store.downloadSearchModel();
      await store.cancelDownload();
      expect(store.searchModelState).toBe('downloading');
      start.reject(new DownloadCancelledError('id'));
      await starting;
      expect(store.searchModelState).toBe('missing');
      expect(store.downloadError).toBeNull();
    });
  });

  describe('import', () => {
    /** Adds the row, and ends when the test says so. */
    const importHeld = () => {
      const work = hold();
      let onProgress!: (done: number) => void;
      indexer.importDocument.mockImplementationOnce(
        async ({name}, _model, progress, onCreated) => {
          const created = row(name, 'indexing');
          onProgress = progress!;
          rows = [created, ...rows];
          onCreated?.(created);
          try {
            await work.promise;
            setStatus(name, 'ready');
            return created;
          } catch (error) {
            rows = rows.filter(({id}) => id !== name);
            throw error;
          }
        },
      );
      return {...work, progress: (done: number) => onProgress(done)};
    };

    it('keeps a new import and a deletion when their list updates overlap', async () => {
      rows = [row('old')];
      await store.open();
      const delayed = hold<StoredDocument[]>();
      jest
        .mocked(documentRepository.getDocuments)
        .mockReturnValueOnce(delayed.promise);
      const removing = store.deleteDocuments(['old']);
      await settle();
      const work = importHeld();
      const importing = store.importFiles([file('new')]);
      delayed.resolve([]);
      await removing;
      const visible = store.documents;
      work.resolve();
      await importing;
      expect(visible).toEqual([row('new', 'indexing')]);
      expect(store.searchable).toEqual([row('new')]);
    });

    it('keeps current import progress visible when an older list arrives', async () => {
      await store.open();
      const old = hold<StoredDocument[]>();
      jest
        .mocked(documentRepository.getDocuments)
        .mockReturnValueOnce(old.promise);
      const refreshing = store.open();
      const work = importHeld();
      const importing = store.importFiles([file('first')]);
      work.progress(0.4);
      old.resolve([]);
      await refreshing;
      const visible = store.documents.map(({id}) => [
        id,
        store.progress.get(id),
      ]);
      work.resolve();
      await importing;
      expect(visible).toEqual([['first', 0.4]]);
      expect(store.searchable).toEqual([row('first')]);
    });

    it('retains a completed import when a previous list finishes loading', async () => {
      await store.open();
      const old = hold<StoredDocument[]>();
      jest
        .mocked(documentRepository.getDocuments)
        .mockReturnValueOnce(old.promise);
      const refreshing = store.open();
      const work = importHeld();
      const importing = store.importFiles([file('first')]);
      work.resolve();
      await importing;
      expect(store.searchable).toEqual([row('first')]);
      old.resolve([]);
      await refreshing;
      expect(store.searchable).toEqual([row('first')]);
    });

    it('shows every file at once, its progress, and when it is ready', async () => {
      await store.open();
      const [first, second] = [importHeld(), importHeld()];
      const importing = store.importFiles([file('a'), file('b')]);
      expect(store.documents.map(({id}) => id)).toEqual(['b', 'a']);
      expect([...store.progress]).toEqual([
        ['a', 0],
        ['b', 0],
      ]);
      expect(indexer.importDocument).toHaveBeenCalledWith(
        file('a'),
        getSearchModel(),
        expect.any(Function),
        expect.any(Function),
      );

      first.progress(0.5);
      expect(store.progress.get('a')).toBe(0.5);
      first.resolve();
      await settle();
      expect([...store.progress.keys()]).toEqual(['b']);
      expect(store.documents).toEqual([row('b', 'indexing'), row('a')]);

      second.resolve();
      await importing;
      expect(store.progress.size).toBe(0);
      expect(store.documents).toEqual([row('b'), row('a')]);
    });

    it('says which file was not added and why', async () => {
      await store.open();
      const [good, bad] = [importHeld(), importHeld()];
      const importing = store.importFiles([file('good'), file('scan')]);
      const error = new Error('No text found');
      bad.reject(error);
      good.resolve();
      await importing;

      expect(store.documents).toEqual([row('good')]);
      expect(store.failedImports).toEqual([{name: 'scan', error}]);
      expect(store.progress.size).toBe(0);
      store.clearFailedImports();
      expect(store.failedImports).toEqual([]);
    });

    it('says in the list why a file still waits for more memory', async () => {
      const error = new EmbeddingMemoryError('exceeds budget', {} as never);
      indexer.importDocument.mockImplementationOnce(
        async ({name}, _model, _progress, onCreated) => {
          rows = [row(name, 'indexing')];
          onCreated?.(rows[0]);
          throw error;
        },
      );
      await store.importFiles([file('a')]);
      expect(store.documents).toEqual([row('a', 'indexing')]);
      expect(store.errors.get('a')).toBe(error);
      expect(store.failedImports).toEqual([]);

      await store.prepareAgain('a');
      expect(store.documents).toEqual([row('a')]);
      expect(store.errors.size).toBe(0);
    });

    it('forgets why a file was not added when it is picked again', async () => {
      const names = () => store.failedImports.map(({name}) => name);
      indexer.importDocument.mockRejectedValue(new Error('No memory'));
      await store.importFiles([file('a'), file('b')]);
      await store.importFiles([file('b')]);
      expect(names()).toEqual(['a', 'b']);

      const again = importHeld();
      const importing = store.importFiles([file('b')]);
      expect(names()).toEqual(['a']);
      again.resolve();
      await importing;
      expect(names()).toEqual(['a']);
    });

    it('keeps the screen on until every file is done', async () => {
      const [good, bad] = [importHeld(), importHeld()];
      const importing = store.importFiles([file('good'), file('scan')]);
      expect(acquireKeepAwake).toHaveBeenCalledTimes(2);
      good.resolve();
      await settle();
      expect(letScreenSleep).toHaveBeenCalledTimes(1);
      bad.reject(new Error('No text found'));
      await importing;
      expect(letScreenSleep).toHaveBeenCalledTimes(2);
    });
  });

  describe('refreshing the Documents page', () => {
    it('does not use the prior list while the deletion refresh is pending', async () => {
      const waiting = row('removed', 'indexing');
      isOnPhone = false;
      rows = [waiting];
      await store.open();
      const older = hold<StoredDocument[]>();
      const latest = hold<StoredDocument[]>();
      jest
        .mocked(documentRepository.getDocuments)
        .mockReturnValueOnce(older.promise)
        .mockReturnValueOnce(latest.promise);
      isOnPhone = true;
      const visit = store.open();
      await settle();
      const removing = store.deleteDocuments(['removed']);
      await settle();
      older.resolve([waiting]);
      await settle();
      const attempts = indexer.indexDocument.mock.calls.length;
      latest.resolve([]);
      await Promise.all([visit, removing]);
      expect(attempts).toBe(0);
      expect(store.documents).toEqual([]);
    });

    it('does not restart indexing for a file deleted during the read', async () => {
      rows = [row('waiting', 'indexing'), row('kept')];
      const old = hold<StoredDocument[]>();
      const original = rows;
      jest
        .mocked(documentRepository.getDocuments)
        .mockReturnValueOnce(old.promise);
      const refreshing = store.open();
      await store.deleteDocuments(['waiting']);
      old.resolve(original);
      await refreshing;
      await settle();
      expect(indexer.indexDocument).not.toHaveBeenCalled();
      expect(store.documents).toEqual([row('kept')]);
    });

    it.each(['cancel', 'error', 'complete'])(
      'keeps the download result when the previous file check finishes after %s',
      async outcome => {
        isOnPhone = false;
        rows = [row('ready')];
        await store.open();
        await store.downloadSearchModel();
        const old = hold<boolean>();
        jest.mocked(RNFS.exists).mockReturnValueOnce(old.promise);
        const refreshing = store.open();
        await settle();
        const problem = new Error('Connection lost');
        if (outcome === 'cancel') {
          await store.cancelDownload();
        } else {
          isDownloading = false;
          if (outcome === 'error') {
            events.onError('', problem);
          } else {
            isOnPhone = true;
            events.onComplete('');
          }
        }
        old.resolve(outcome !== 'complete');
        await refreshing;
        expect(store.downloadError).toBe(outcome === 'error' ? problem : null);
        expect(store.searchModelState).toBe(
          outcome === 'complete' ? 'ready' : 'missing',
        );
        expect(store.searchable).toEqual(outcome === 'complete' ? rows : []);
      },
    );

    it('starts indexing a current interrupted import only once', async () => {
      rows = [row('waiting', 'indexing')];
      const work = hold<boolean>();
      indexer.indexDocument.mockReturnValueOnce(work.promise);
      await store.open();
      await store.open();
      const calls = indexer.indexDocument.mock.calls.length;
      setStatus('waiting', 'ready');
      work.resolve(true);
      await settle();
      expect(calls).toBe(1);
      expect(store.searchable).toEqual(rows);
    });

    it('keeps deleted documents out of the list when a previous read finishes', async () => {
      rows = [row('first'), row('second')];
      await store.open();
      store.setAsking('all');
      const old = hold<StoredDocument[]>();
      const original = rows;
      jest
        .mocked(documentRepository.getDocuments)
        .mockReturnValueOnce(old.promise);
      const refreshing = store.open();
      await store.deleteDocuments(['first']);
      expect(store.asked).toEqual([row('second')]);
      old.resolve(original);
      await refreshing;
      expect(store.documents).toEqual([row('second')]);
      expect(store.asked).toEqual([row('second')]);
    });

    it('keeps the result of the latest model file check across visits', async () => {
      const older = hold<boolean>();
      jest.mocked(RNFS.exists).mockReturnValueOnce(older.promise);
      const first = store.open();
      await settle();
      isOnPhone = false;
      await store.open();
      older.resolve(true);
      await first;
      expect(store.searchModelState).toBe('missing');
    });

    it('does not return to ready when a file check finishes after deletion', async () => {
      rows = [row('first')];
      await store.open();
      const old = hold<boolean>();
      jest.mocked(RNFS.exists).mockReturnValueOnce(old.promise);
      const refreshing = store.open();
      await settle();
      await store.deleteSearchModel();
      expect(store.searchModelState).toBe('missing');
      isOnPhone = false;
      old.resolve(true);
      await refreshing;
      expect(store.searchModelState).toBe('missing');
      expect(store.searchable).toEqual([]);
    });

    it('detects a missing file on a new visit after the model was ready', async () => {
      rows = [row('first')];
      await store.open();
      expect(store.searchable).toEqual(rows);
      isOnPhone = false;
      await store.open();
      expect(store.searchModelState).toBe('missing');
      expect(store.searchable).toEqual([]);
    });

    it('keeps a completed download when the previous file check saw no model', async () => {
      isOnPhone = false;
      await store.open();
      const old = hold<boolean>();
      jest.mocked(RNFS.exists).mockReturnValueOnce(old.promise);
      const refreshing = store.open();
      await settle();
      await store.downloadSearchModel();
      isOnPhone = true;
      isDownloading = false;
      events.onComplete('');
      old.resolve(false);
      await refreshing;
      expect(store.searchModelState).toBe('ready');
    });
  });

  describe('list', () => {
    it('goes on with a document that was cut short, but not twice', async () => {
      rows = [row('cut', 'indexing'), row('done'), row('bad', 'failed')];
      const work = hold<boolean>();
      indexer.indexDocument.mockReturnValueOnce(work.promise);
      await store.open();
      await store.open();
      expect(indexer.indexDocument.mock.calls).toEqual([
        ['cut', getSearchModel(), expect.any(Function)],
      ]);
      expect([...store.progress]).toEqual([['cut', 0]]);

      setStatus('cut', 'ready');
      work.resolve(true);
      await settle();
      expect(store.progress.size).toBe(0);
      expect(store.documents[0]).toEqual(row('cut'));
    });

    it('leaves documents alone while there is no search model', async () => {
      isOnPhone = false;
      rows = [row('cut', 'indexing')];
      await store.open();
      expect(store.isLoaded).toBe(true);
      expect(store.documents).toEqual(rows);
      expect(indexer.indexDocument).not.toHaveBeenCalled();
    });

    it('says why a document is not ready, until the next try', async () => {
      rows = [row('a', 'failed')];
      await store.open();
      const error = new Error('No memory');
      indexer.indexDocument.mockRejectedValueOnce(error);
      await store.prepareAgain('a');
      expect(store.errors.get('a')).toBe(error);
      expect(store.progress.size).toBe(0);

      await store.prepareAgain('a');
      expect(store.errors.size).toBe(0);
      expect(store.documents).toEqual([row('a')]);
    });

    it('keeps the screen on while a document is prepared again', async () => {
      const work = hold<boolean>();
      indexer.indexDocument.mockReturnValueOnce(work.promise);
      const preparing = store.prepareAgain('a');
      expect(acquireKeepAwake).toHaveBeenCalledTimes(1);
      expect(letScreenSleep).not.toHaveBeenCalled();
      work.reject(new Error('No memory'));
      await preparing;
      expect(letScreenSleep).toHaveBeenCalledTimes(1);
    });

    it('deletes documents, and shows what is left after an error', async () => {
      rows = [row('a'), row('b'), row('c')];
      await store.open();
      await store.deleteDocuments(['a']);
      expect(store.documents).toEqual([row('b'), row('c')]);

      const remove = indexer.deleteDocument.getMockImplementation()!;
      indexer.deleteDocument
        .mockImplementationOnce(remove)
        .mockRejectedValueOnce(new Error('Phone is full'));
      await expect(store.deleteDocuments(['b', 'c'])).rejects.toThrow(
        'Phone is full',
      );
      expect(store.documents).toEqual([row('c')]);
    });
  });

  describe('files of deleted documents (#426)', () => {
    it('are deleted at each visit, and the list does not wait', async () => {
      rows = [row('a')];
      indexer.deleteLeftovers.mockReturnValue(hold().promise);
      await store.open();
      await store.open();
      expect(store.documents).toEqual([row('a')]);
      expect(indexer.deleteLeftovers).toHaveBeenCalledTimes(2);
    });

    it('do not break the list when they can not be deleted', async () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      rows = [row('a')];
      indexer.deleteLeftovers.mockRejectedValue(new Error('No access'));
      await store.open();
      await settle();
      expect(store.documents).toEqual([row('a')]);
      expect(warn).toHaveBeenCalledTimes(1);
      warn.mockRestore();
    });
  });

  describe('questions', () => {
    const room: PromptRoom = {maxTokens: 1000, countTokens: () => 100};
    const chunk = {
      docId: 'a',
      chunkIndex: 0,
      page: 3,
      charStart: 10,
      charEnd: 40,
      text: 'The bike may weigh 230 kg.',
      score: 0.9,
    };

    it('are about the ready documents, or only the chosen ones', async () => {
      rows = [row('a'), row('b'), row('c', 'failed')];
      await store.open();
      expect(store.asked).toEqual([]);
      store.setAsking('all');
      expect(store.asked.map(({id}) => id)).toEqual(['a', 'b']);
      store.setAsking(['b', 'c']);
      expect(store.asked.map(({id}) => id)).toEqual(['b']);
      await store.deleteDocuments(['b']);
      expect(store.asked).toEqual([]);
    });

    it('find nothing to ask without the search model', async () => {
      rows = [row('a')];
      isOnPhone = false;
      await store.open();
      store.setAsking('all');
      expect(store.asked).toEqual([]);
    });

    it('get the parts of the documents, and sources without their text', async () => {
      const search = hold<any>();
      indexer.findChunks.mockReturnValue(search.promise);
      const {signal} = new AbortController();
      const documents = [{...row('a'), pageCount: 12}, row('b')];
      const asked = store.prepareQuestion('How heavy?', documents, {
        ...room,
        signal,
      });
      expect(store.isSearching).toBe(true);
      search.resolve({chunks: [chunk], skipped: [{id: 'b'}]});
      const {text, sources, skipped} = await asked;
      expect(store.isSearching).toBe(false);
      expect(indexer.findChunks).toHaveBeenCalledWith(
        'How heavy?',
        ['a', 'b'],
        getSearchModel(),
        undefined,
        signal,
      );
      expect(text).toContain('[1] a, page 3\nThe bike may weigh 230 kg.');
      expect(text).toContain('Question: How heavy?');
      // The chats are in the cloud backup, the text of documents must not be.
      expect(sources).toEqual([
        {
          index: 1,
          docId: 'a',
          title: 'a',
          page: 3,
          pageCount: 12,
          charStart: 10,
          charEnd: 40,
        },
      ]);
      expect(skipped).toBe(1);
    });

    it('keep why a document could not be used, until it can be used again', async () => {
      const ask = (skipped: SkippedDocument[], signal?: AbortSignal) => {
        indexer.findChunks.mockResolvedValue({chunks: [chunk], skipped});
        return store.prepareQuestion('How heavy?', [row('a'), row('b')], {
          ...room,
          signal,
        });
      };
      const error = new Error('This file is damaged');
      await ask([{id: 'b', error}]);
      expect([...store.errors]).toEqual([['b', error]]);
      // A stopped question tells nothing about its documents.
      const stop = new AbortController();
      stop.abort();
      await ask([], stop.signal);
      expect([...store.errors]).toEqual([['b', error]]);
      await ask([]);
      expect(store.errors.size).toBe(0);
    });

    it('leave out a document that the last question could not use', async () => {
      rows = [row('a'), row('b')];
      await store.open();
      store.setAsking('all');
      indexer.findChunks.mockImplementation(async () => {
        setStatus('b', 'failed');
        return {chunks: [chunk], skipped: [{id: 'b', error: new Error('')}]};
      });
      const ask = () => store.prepareQuestion('How heavy?', store.asked, room);
      // The question has its answer, also when the list can't be read again.
      jest
        .mocked(documentRepository.getDocuments)
        .mockRejectedValueOnce(new Error('busy'));
      expect((await ask()).skipped).toBe(1);
      await ask();
      expect(store.asked.map(({id}) => id)).toEqual(['a']);
    });

    it.each([
      ['noText', []],
      ['noRoom', [chunk]],
    ])('end with the reason %s', async (reason, chunks) => {
      indexer.findChunks.mockResolvedValue({chunks, skipped: []});
      await expect(
        store.prepareQuestion('How heavy?', [row('a')], {
          ...room,
          maxTokens: 5,
        }),
      ).rejects.toMatchObject({name: 'DocumentQuestionError', reason});
      expect(store.isSearching).toBe(false);
    });
  });
});
