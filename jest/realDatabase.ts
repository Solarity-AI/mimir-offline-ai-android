import {Database} from '@nozbe/watermelondb';

import LokiJSAdapter from '../node_modules/@nozbe/./watermelondb/adapters/lokijs';
import {DocChunk, Document} from '../src/database/models';
import schema from '../src/database/documentsSchema';

/**
 * The real database of the documents in memory instead of the mock, for tests
 * of queries and batches. A test also has to undo the mock of
 * `@nozbe/watermelondb`: see `DocumentRepository.test.ts`.
 */
const documentsDatabase = new Database({
  adapter: new LokiJSAdapter({
    schema,
    useWebWorker: false,
    useIncrementalIndexedDB: false,
    // Saving on a timer would keep Jest from ending.
    extraLokiOptions: {autosave: false},
  }),
  modelClasses: [Document, DocChunk],
});

export const getDocumentsDatabase = () => documentsDatabase;
