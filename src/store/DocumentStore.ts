import * as RNFS from '@dr.pogodin/react-native-fs';
import {makeAutoObservable, observable, observableRef, runInAction} from 'mobx';

import {
  documentRepository,
  type StoredDocument,
} from '../repositories/DocumentRepository';
import {DownloadCancelledError, downloadManager} from '../services/downloads';
import {
  documentIndexer,
  type PickedDocument,
  type SkippedDocument,
} from '../services/rag';
import {
  buildDocumentPrompt,
  DocumentQuestionError,
  type AnswerSource,
  type DocumentPromptInput,
} from '../services/rag/cite';
import {EmbeddingMemoryError} from '../services/rag/embed';
import {getSearchModel, searchModelFile} from '../services/rag/searchModel';
import {acquireKeepAwake} from '../utils/keepAwake';

/** `checking` until the app knows if the file is on the phone. */
export type SearchModelState = 'checking' | 'missing' | 'downloading' | 'ready';

/** A picked file that was not added, so it is not in the list. */
export interface FailedImport {
  name: string;
  error: unknown;
}

/** The room for a prompt in the context of the chat model. */
export type PromptRoom = Pick<
  DocumentPromptInput,
  'countTokens' | 'maxTokens'
> & {
  /** Ends the search. */
  signal?: AbortSignal;
};

export interface DocumentQuestion {
  /** The question with the parts of the documents, for the chat model. */
  text: string;
  sources: AnswerSource[];
  /** Number of documents that could not be searched. */
  skipped: number;
}

/** The imported documents, and the search model that prepares their text. */
export class DocumentStore {
  /** Newest first. */
  documents: StoredDocument[] = [];
  isLoaded = false;
  readonly searchModelBytes = searchModelFile.size;
  searchModelState: SearchModelState = 'checking';
  /** From 0 to 100. */
  downloadProgress = 0;
  downloadError: Error | null = null;
  /** The finished part, from 0 to 1, of each document that is being prepared. */
  progress = observable.map<string, number>();
  /** Why a document could not be prepared. A restart of the app forgets it. */
  errors = observable.map<string, unknown>([], {deep: false});
  failedImports: FailedImport[] = [];
  /** The documents the next questions are about. Null: about none. */
  asking: 'all' | readonly string[] | null = null;
  /** A stopped search can still run while the next one starts. */
  private searches = 0;
  // A list read and a model file check can finish in different orders.
  private listRead = 0;
  private modelCheck = 0;

  constructor() {
    makeAutoObservable(this, {
      documents: observableRef,
      asking: observableRef,
    });
    downloadManager.setCallbacksFor(searchModelFile.id, {
      onProgress: (_id, {progress}) =>
        runInAction(() => {
          this.downloadProgress = progress;
        }),
      onComplete: () => {
        runInAction(() => {
          this.modelCheck += 1;
          this.searchModelState = 'ready';
        });
        this.finishCutShort();
      },
      onError: (_id, error) => this.endDownload(error),
    });
  }

  /** The documents that a question can search now. */
  get searchable(): StoredDocument[] {
    return this.searchModelState === 'ready'
      ? this.documents.filter(
          ({id, status}) => status === 'ready' && !this.progress.has(id),
        )
      : [];
  }

  /** The documents the next question is about. */
  get asked(): StoredDocument[] {
    const {asking} = this;
    if (asking === null) {
      return [];
    }
    return asking === 'all'
      ? this.searchable
      : this.searchable.filter(({id}) => asking.includes(id));
  }

  get isSearching(): boolean {
    return this.searches > 0;
  }

  /**
   * The memory the search model takes now, while it prepares a document or
   * searches one. Not observable: ask again for each check.
   */
  loadedSearchModelBytes(): number {
    return documentIndexer.loadedModelBytes;
  }

  setAsking(asking: DocumentStore['asking']) {
    this.asking = asking;
  }

  /** Finds the parts of these documents that answer a question. */
  async prepareQuestion(
    question: string,
    documents: readonly StoredDocument[],
    {signal, ...room}: PromptRoom,
  ): Promise<DocumentQuestion> {
    this.searches += 1;
    try {
      const {chunks, skipped} = await documentIndexer.findChunks(
        question,
        documents.map(({id}) => id),
        getSearchModel(),
        undefined,
        signal,
      );
      if (!signal?.aborted) {
        this.keepErrors(documents, skipped);
      }
      if (skipped.length > 0) {
        // The next question leaves them out. This one has its parts already.
        await this.readDocuments().catch(error =>
          console.warn('The list of documents was not read again:', error),
        );
      }
      const asked = new Map(documents.map(document => [document.id, document]));
      const titleOf = (id: string) => asked.get(id)?.title ?? '';
      const prompt = await buildDocumentPrompt({
        question,
        chunks,
        titleOf,
        ...room,
      });
      if (!prompt) {
        throw new DocumentQuestionError(chunks.length ? 'noRoom' : 'noText');
      }
      return {
        text: prompt.text,
        sources: prompt.sources.map(({excerpt: _, ...source}) => ({
          ...source,
          title: titleOf(source.docId),
          pageCount: asked.get(source.docId)?.pageCount ?? 1,
        })),
        skipped: skipped.length,
      };
    } finally {
      runInAction(() => {
        this.searches -= 1;
      });
    }
  }

  /** Reads the list, and goes on with what the last app start left half done. */
  async open(): Promise<void> {
    await Promise.all([this.readDocuments(), this.findSearchModel()]);
    this.finishCutShort();
    // Nobody has to wait for this, and the next visit tries it again.
    documentIndexer
      .deleteLeftovers()
      .catch(error =>
        console.warn('The files of deleted documents were not deleted:', error),
      );
  }

  async downloadSearchModel(): Promise<void> {
    if (this.searchModelState !== 'missing') {
      return;
    }
    this.modelCheck += 1;
    this.searchModelState = 'downloading';
    this.downloadProgress = 0;
    this.downloadError = null;
    try {
      await downloadManager.startDownload(
        searchModelFile,
        getSearchModel().modelPath,
      );
    } catch (error) {
      this.endDownload(error);
    }
  }

  async cancelDownload(): Promise<void> {
    await downloadManager.cancelDownload(searchModelFile.id);
    // One that was still starting ends with an error a little later.
    if (
      this.searchModelState === 'downloading' &&
      !downloadManager.isDownloading(searchModelFile.id)
    ) {
      this.endDownload(null);
    }
  }

  async deleteSearchModel(): Promise<void> {
    const {modelPath} = getSearchModel();
    if (await RNFS.exists(modelPath)) {
      await RNFS.unlink(modelPath);
    }
    runInAction(() => {
      this.modelCheck += 1;
      this.searchModelState = 'missing';
    });
  }

  /** Adds picked files. One that can't be added goes to `failedImports`. */
  async importFiles(files: readonly PickedDocument[]): Promise<void> {
    const names = new Set(files.map(({name}) => name));
    this.failedImports = this.failedImports.filter(
      ({name}) => !names.has(name),
    );
    await Promise.all(files.map(file => this.importFile(file)));
  }

  clearFailedImports() {
    this.failedImports = [];
  }

  /** Prepares a document again, for example after an error. */
  async prepareAgain(id: string): Promise<void> {
    if (this.progress.has(id)) {
      return;
    }
    this.progress.set(id, 0);
    this.errors.delete(id);
    // The work stands still while the phone sleeps.
    const letScreenSleep = acquireKeepAwake();
    try {
      await documentIndexer.indexDocument(id, getSearchModel(), done =>
        this.setProgress(id, done),
      );
    } catch (error) {
      runInAction(() => this.errors.set(id, error));
    } finally {
      letScreenSleep();
      await this.endProgress(id);
    }
  }

  async deleteDocuments(ids: readonly string[]): Promise<void> {
    try {
      for (const id of ids) {
        await documentIndexer.deleteDocument(id);
        runInAction(() => {
          this.errors.delete(id);
          // A download or an older visit can finish before the final refresh.
          // It must not restart indexing a document that is already gone.
          this.documents = this.documents.filter(item => item.id !== id);
        });
      }
    } finally {
      await this.readDocuments();
    }
  }

  private async importFile(file: PickedDocument): Promise<void> {
    let id = '';
    const letScreenSleep = acquireKeepAwake();
    try {
      await documentIndexer.importDocument(
        file,
        getSearchModel(),
        done => this.setProgress(id, done),
        document =>
          runInAction(() => {
            id = document.id;
            this.progress.set(id, 0);
            this.documents = [document, ...this.documents];
          }),
      );
    } catch (error) {
      runInAction(() => {
        if (error instanceof EmbeddingMemoryError) {
          // The document is in the list, and "Try again" stands next to it.
          this.errors.set(id, error);
        } else {
          this.failedImports.push({name: file.name, error});
        }
      });
    } finally {
      letScreenSleep();
      await this.endProgress(id);
    }
  }

  /** Why a question could not use a document: the Documents page shows it. */
  private keepErrors(
    asked: readonly StoredDocument[],
    skipped: readonly SkippedDocument[],
  ) {
    for (const {id} of asked) {
      this.errors.delete(id);
    }
    for (const {id, error} of skipped) {
      if (error !== undefined) {
        this.errors.set(id, error);
      }
    }
  }

  private setProgress(id: string, done: number) {
    this.progress.set(id, done);
  }

  private async endProgress(id: string): Promise<void> {
    try {
      // First the list: a row without progress looks cut short until then.
      await this.readDocuments();
    } finally {
      runInAction(() => this.progress.delete(id));
    }
  }

  private async readDocuments(): Promise<void> {
    const read = ++this.listRead;
    const previous = this.documents;
    const documents = await documentRepository.getDocuments();
    if (read !== this.listRead) {
      return;
    }
    // A new import or deletion changed the list during the read. Get a
    // fresh snapshot so changes on disk and in the visible list both survive.
    if (previous !== this.documents) {
      return this.readDocuments();
    }
    runInAction(() => {
      this.documents = documents;
      this.isLoaded = true;
    });
  }

  private async findSearchModel(): Promise<void> {
    const check = ++this.modelCheck;
    const {id} = searchModelFile;
    if (!downloadManager.isDownloading(id)) {
      // Android goes on with a download while the app is closed.
      await downloadManager.syncWithActiveDownloads([searchModelFile]);
    }
    const isOnPhone = await RNFS.exists(getSearchModel().modelPath);
    if (check !== this.modelCheck) {
      return;
    }
    runInAction(() => {
      if (downloadManager.isDownloading(id)) {
        this.searchModelState = 'downloading';
        // The next event can take long, for example without a network.
        this.downloadProgress = downloadManager.getDownloadProgress(id);
      } else {
        this.searchModelState = isOnPhone ? 'ready' : 'missing';
      }
    });
  }

  /** Without an error when the user stopped it. */
  private endDownload(error: unknown) {
    this.modelCheck += 1;
    this.searchModelState = 'missing';
    this.downloadProgress = 0;
    this.downloadError =
      error instanceof Error && !(error instanceof DownloadCancelledError)
        ? error
        : null;
  }

  /** A document that says `indexing`, and is not, was cut short. */
  private finishCutShort() {
    if (this.searchModelState !== 'ready') {
      return;
    }
    for (const {id, status} of this.documents) {
      if (status === 'indexing') {
        this.prepareAgain(id);
      }
    }
  }
}

export const documentStore = new DocumentStore();
