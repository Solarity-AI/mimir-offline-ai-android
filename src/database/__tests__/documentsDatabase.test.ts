import {readFileSync} from 'fs';
import {join} from 'path';

import type {Database} from '@nozbe/watermelondb';

import {database as chatDatabase, getDocumentsDatabase} from '..';
import {documentRepository} from '../../repositories/DocumentRepository';

// The real `src/database` on the in-memory database of WatermelonDB. Every
// import below `@nozbe/watermelondb` gets this 1 mock, so its default export
// stands for the SQLite adapter. The "/./" is explained in migrateFrom8.test.ts.
jest.mock('@nozbe/watermelondb', () => {
  const real = (path: string) =>
    jest.requireActual(`../../../node_modules/@nozbe/./watermelondb${path}`);
  const LokiJSAdapter = real('/adapters/lokijs').default;
  const opened: string[] = [];
  const failures: Array<(error: Error) => void> = [];
  return {
    opened,
    failures,
    ...real(''),
    ...real('/decorators'),
    ...real('/Schema/migrations'),
    __esModule: true,
    default: class extends LokiJSAdapter {
      constructor({schema, migrations, dbName, onSetUpError}: any) {
        super({
          schema,
          migrations,
          dbName,
          useWebWorker: false,
          useIncrementalIndexedDB: false,
          extraLokiOptions: {autosave: false},
        });
        opened.push(dbName);
        failures.push(onSetUpError);
      }
    },
  };
});
jest.mock('..', () => jest.requireActual('..'));

const ROOT = join(__dirname, '../../..');

const TABLES = ['documents', 'doc_chunks'];
const {opened, failures} = jest.requireMock('@nozbe/watermelondb') as any as {
  opened: string[];
  failures: Array<(error: Error) => void>;
};
/** Before any test asks for the documents. */
const openedAtStart = [...opened];

/** A database with the files that SQLite keeps next to it. */
const filesOf = (database: Database) => {
  const {dbName} = (database.adapter as any).underlyingAdapter;
  return ['', '-wal', '-shm', '-journal'].map(
    end => ['root', `${dbName}.db${end}`] as const,
  );
};
const documentFiles = filesOf(getDocumentsDatabase());
const PICKED_FILES = [
  ['file', 'documents/doc-a.pdf'],
  ['file', 'rag/doc-a.f32'],
] as const;

/** The include and exclude lines in 1 section of a backup rule file. */
function rulesOf(file: string, section: string) {
  const xml = readFileSync(
    join(ROOT, 'android/app/src/main/res/xml', file),
    'utf8',
  ).replace(/<!--[\s\S]*?-->/g, '');
  const body = xml.split(`<${section}`)[1].split(`</${section}>`)[0];
  return [...body.matchAll(/<(include|exclude)\b([^>]*)>/g)].map(
    ([, type, attributes]) => {
      const read = (name: string) =>
        attributes.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? '';
      return {
        type,
        domain: read('domain'),
        path: read('path').replace(/\/$/, ''),
        flag: read('requireFlags'),
      };
    },
  );
}

type Transport = 'clientSideEncryption' | 'deviceToDeviceTransfer';

/**
 * As Android reads them: without an include all is taken, an exclude wins, and
 * an include with a flag only counts for that kind of backup.
 */
function takes(
  rules: ReturnType<typeof rulesOf>,
  transport: Transport,
  [domain, file]: readonly [string, string],
) {
  const covered = (type: string) =>
    rules.some(
      rule =>
        rule.type === type &&
        rule.domain === domain &&
        ['', transport].includes(rule.flag) &&
        ['.', file].concat(file.split('/')[0]).includes(rule.path),
    );
  const listed = rules.some(({type}) => type === 'include');
  return !covered('exclude') && (!listed || covered('include'));
}

describe('the text of imported documents', () => {
  it('is not saved in the database of the chats', async () => {
    await documentRepository.createDocument({
      id: 'doc-a',
      title: 'A book',
      filename: 'book.pdf',
      mimeType: 'application/pdf',
      filePath: 'documents/doc-a.pdf',
    });
    await documentRepository.saveIndex('doc-a', {
      pageCount: 1,
      embeddingModelId: 'multilingual-e5-small',
      chunks: [{page: 1, charStart: 0, charEnd: 5, text: 'Hello'}],
    });

    for (const table of TABLES) {
      const all = getDocumentsDatabase().get(table).query().serialize();
      expect(await getDocumentsDatabase().adapter.count(all)).toBe(1);
      // The tables are still there, see `schema.ts`, but no code can use them.
      expect(await chatDatabase.adapter.count(all)).toBe(0);
      expect(chatDatabase.collections.get(table)).toBeNull();
    }
  });

  it('is not opened with the app, so a broken file does not stop the chats', () => {
    expect(openedAtStart).toEqual(['pocketpalai']);
  });

  it('is opened again after it could not be opened', () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const timesOpened = () =>
      opened.filter(name => name === 'documents').length;
    getDocumentsDatabase();
    expect(timesOpened()).toBe(1);
    failures.at(-1)!(new Error('No space left on the phone'));
    getDocumentsDatabase();
    getDocumentsDatabase();
    expect(timesOpened()).toBe(2);
  });

  // The cloud backup allows 25 MB for the whole app. Above that Android saves
  // nothing, so the text of a few dozen books would cost the user the chats.
  it.each([
    ['Android 12 and newer', 'backup_rules_12_plus.xml', 'cloud-backup'],
    ['Android 9 to 11', 'backup_rules_legacy.xml', 'full-backup-content'],
  ])('is not in the cloud backup of %s, the chats are', (_, file, section) => {
    const rules = rulesOf(file, section);
    const inCloud = (path: readonly [string, string]) =>
      takes(rules, 'clientSideEncryption', path);

    const [chats] = filesOf(chatDatabase);
    expect(inCloud(chats)).toBe(true);
    expect([...documentFiles, ...PICKED_FILES].filter(inCloud)).toEqual([]);
  });

  it.each([
    ['Android 12 and newer', 'backup_rules_12_plus.xml', 'device-transfer'],
    ['Android 9 to 11', 'backup_rules_legacy.xml', 'full-backup-content'],
  ])('moves from %s to a new phone, like the chats', (_, file, section) => {
    const rules = rulesOf(file, section);
    const moved = [
      ...filesOf(chatDatabase).slice(0, 3),
      ...documentFiles.slice(0, 3),
      ...PICKED_FILES,
    ];
    for (const path of moved) {
      expect([path, takes(rules, 'deviceToDeviceTransfer', path)]).toEqual([
        path,
        true,
      ]);
    }
  });

  it('is in the folder that the backup rules call "root"', () => {
    const source = readFileSync(
      join(
        ROOT,
        'node_modules/@nozbe/watermelondb/native/android-jsi/src/main/java/com/nozbe/watermelondb/jsi/JSIInstaller.java',
      ),
      'utf8',
    );
    expect(source).toContain(
      'context.getDatabasePath(dbName + ".db").getPath().replace("/databases", "")',
    );
  });
});
