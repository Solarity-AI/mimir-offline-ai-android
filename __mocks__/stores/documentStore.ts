import {makeAutoObservable, observable} from 'mobx';

import type {
  DocumentStore,
  FailedImport,
  SearchModelState,
} from '../../src/store/DocumentStore';
import type {StoredDocument} from '../../src/repositories/DocumentRepository';

class MockDocumentStore {
  documents: StoredDocument[] = [];
  isLoaded = true;
  searchModelBytes = 132_439_008;
  searchModelState: SearchModelState = 'ready';
  downloadProgress = 0;
  downloadError: Error | null = null;
  progress = observable.map<string, number>();
  errors = observable.map<string, unknown>([], {deep: false});
  failedImports: FailedImport[] = [];
  asking: DocumentStore['asking'] = null;
  searchable: StoredDocument[] = [];
  asked: StoredDocument[] = [];
  isSearching = false;

  open = jest.fn().mockResolvedValue(undefined);
  downloadSearchModel = jest.fn().mockResolvedValue(undefined);
  cancelDownload = jest.fn().mockResolvedValue(undefined);
  deleteSearchModel = jest.fn().mockResolvedValue(undefined);
  importFiles = jest.fn().mockResolvedValue(undefined);
  clearFailedImports = jest.fn();
  prepareAgain = jest.fn().mockResolvedValue(undefined);
  deleteDocuments = jest.fn().mockResolvedValue(undefined);
  setAsking = jest.fn();
  prepareQuestion = jest.fn();
  loadedSearchModelBytes = jest.fn(() => 0);

  constructor() {
    makeAutoObservable(this, {
      open: false,
      downloadSearchModel: false,
      cancelDownload: false,
      deleteSearchModel: false,
      importFiles: false,
      clearFailedImports: false,
      prepareAgain: false,
      deleteDocuments: false,
      setAsking: false,
      prepareQuestion: false,
      loadedSearchModelBytes: false,
    });
  }
}

export const mockDocumentStore = new MockDocumentStore();
