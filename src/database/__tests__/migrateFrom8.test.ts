import {DatabaseSync} from 'node:sqlite';

import migrations from '../migrations';
import schema from '../schema';

// Real WatermelonDB code instead of the mock: the "/./" keeps the name mapper
// in jest.config.js from replacing these paths.
jest.mock('@nozbe/watermelondb', () => ({
  ...jest.requireActual('../../../node_modules/@nozbe/./watermelondb/Schema'),
  ...jest.requireActual(
    '../../../node_modules/@nozbe/./watermelondb/Schema/migrations',
  ),
}));

const {encodeSchema, encodeMigrationSteps} = jest.requireActual(
  '../../../node_modules/@nozbe/./watermelondb/adapters/sqlite/encodeSchema',
);
const {stepsForMigration} = jest.requireActual(
  '../../../node_modules/@nozbe/./watermelondb/Schema/migrations/stepsForMigration',
);

const NEW_TABLES = ['documents', 'doc_chunks'];
const tables: Record<string, any> = (schema as any).tables;

/** A database file as version 8 of the app left it, with 1 chat in it. */
function openVersion8(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  const version8Tables = Object.fromEntries(
    Object.entries(tables)
      .filter(([name]) => !NEW_TABLES.includes(name))
      .map(([name, table]) => [
        name,
        {
          ...table,
          columns: Object.fromEntries(
            Object.entries(table.columns).filter(
              ([column]) =>
                name !== 'chat_sessions' || column !== 'system_prompt',
            ),
          ),
        },
      ]),
  );
  db.exec(encodeSchema({tables: version8Tables}));
  db.exec(`
    insert into chat_sessions (id, _changed, _status, title, date, pinned, created_at, updated_at)
      values ('s1', '', 'created', 'Trip', '2026-12-01', 1, 10, 20);
    insert into messages (id, _changed, _status, session_id, author, text, type, created_at, metadata, position)
      values ('m1', '', 'created', 's1', 'user', 'Hello', 'text', 11, '{}', 0),
             ('m2', '', 'created', 's1', 'assistant', 'Hi', 'text', 12, '{}', 1);
  `);
  return db;
}

const migrate = (db: DatabaseSync) =>
  db.exec(
    encodeMigrationSteps(
      stepsForMigration({
        migrations,
        fromVersion: 8,
        toVersion: schema.version,
      }),
    ),
  );

/** Tables and indices with the SQL that made them, in a fixed order. */
const layout = (db: DatabaseSync) =>
  db
    .prepare('select type, name, sql from sqlite_master order by type, name')
    .all()
    .map(row => ({...row}));

describe('migration from database version 8 to the current one', () => {
  it('keeps every chat and message as it was', () => {
    const db = openVersion8();
    const read = () => ({
      sessions: db.prepare('select * from chat_sessions').all(),
      messages: db.prepare('select * from messages order by position').all(),
    });
    const before = read();
    expect(before.sessions).toHaveLength(1);
    expect(before.messages).toHaveLength(2);

    migrate(db);

    expect(read()).toEqual({
      ...before,
      sessions: before.sessions.map(row => ({...row, system_prompt: null})),
    });
    db.close();
  });

  it('gives the same tables and indices as a new installation', () => {
    const migrated = openVersion8();
    migrate(migrated);
    const fresh = new DatabaseSync(':memory:');
    fresh.exec(encodeSchema(schema));

    expect(layout(migrated)).toEqual(layout(fresh));
    expect(layout(migrated).map(({name}) => name)).toEqual(
      expect.arrayContaining([...NEW_TABLES, 'doc_chunks_document_id']),
    );
    migrated.close();
    fresh.close();
  });
});
