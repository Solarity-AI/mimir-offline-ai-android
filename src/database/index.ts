import {Database} from '@nozbe/watermelondb';
import SQLiteAdapter from '@nozbe/watermelondb/adapters/sqlite';
import {schemaMigrations} from '@nozbe/watermelondb/Schema/migrations';
import documentsSchema from './documentsSchema';
import schema from './schema';
import migrations from './migrations';
import {
  ChatSession,
  Message,
  CompletionSetting,
  GlobalSetting,
  CachedPal,
  UserLibrary,
  SyncStatus,
  LocalPal,
  Document,
  DocChunk,
} from './models';

const adapter = new SQLiteAdapter({
  schema,
  migrations,
  dbName: 'pocketpalai',
  jsi: true, // enable JSI for better performance if available
  onSetUpError: error => {
    console.error('Database setup error:', error);
  },
});

export const database = new Database({
  adapter,
  modelClasses: [
    ChatSession,
    Message,
    CompletionSetting,
    GlobalSetting,
    CachedPal,
    UserLibrary,
    SyncStatus,
    LocalPal,
  ],
});

let documentsDatabase: Database | undefined;

/**
 * The imported documents have a file of their own that the backup rules in
 * `android/app/src/main/res/xml` leave out of the cloud backup. Android allows
 * 25 MB there for the whole app and saves nothing above that, so the text of
 * the documents would cost the user the backup of the chats.
 *
 * Opened when it is needed: WatermelonDB throws for a file that can't be
 * opened, and at the start of the app that would take the chats with it.
 */
export function getDocumentsDatabase(): Database {
  documentsDatabase ??= new Database({
    adapter: new SQLiteAdapter({
      schema: documentsSchema,
      // Without this list a new schema version would empty the file.
      migrations: schemaMigrations({migrations: []}),
      dbName: 'documents',
      jsi: true,
      onSetUpError: error => {
        console.error('Documents database setup error:', error);
      },
    }),
    modelClasses: [Document, DocChunk],
  });
  return documentsDatabase;
}

export {
  ChatSession,
  Message,
  CompletionSetting,
  GlobalSetting,
  CachedPal,
  UserLibrary,
  SyncStatus,
  LocalPal,
  Document,
  DocChunk,
};
