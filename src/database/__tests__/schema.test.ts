import migrations from '../migrations';
import schema from '../schema';

// The watermelondb mock's `addColumns` takes (table, columns) where the real API
// takes a single {table, columns} object, so a mocked step nests the payload
// under `step.table`. Unwrap either shape.
function stepPayload(step: any): {table: string; columns: any[]} {
  return typeof step.table === 'object' ? step.table : step;
}

const migrationList: any[] = (migrations as any).migrations;

describe('database schema and migrations agree', () => {
  it('schema version equals the highest migration toVersion', () => {
    const maxToVersion = Math.max(...migrationList.map(m => m.toVersion));
    expect((schema as any).version).toBe(maxToVersion);
  });

  it('migration toVersions are contiguous and start at 2', () => {
    const versions = migrationList.map(m => m.toVersion).sort((a, b) => a - b);
    expect(versions[0]).toBe(2);
    versions.forEach((version, index) => {
      expect(version).toBe(index + 2);
    });
  });

  it('every added column exists in the schema with a matching definition', () => {
    const tables: Record<string, any> = {};
    for (const table of (schema as any).tables) {
      tables[table.name] = table;
    }

    for (const migration of migrationList) {
      for (const step of migration.steps) {
        if (step.type !== 'add_columns') {
          continue;
        }
        const {table, columns} = stepPayload(step);

        expect(tables[table]).toBeDefined();

        for (const column of columns) {
          const declared = tables[table].columns.find(
            (c: any) => c.name === column.name,
          );
          expect(declared).toBeDefined();
          expect(declared.type).toBe(column.type);
          expect(Boolean(declared.isOptional)).toBe(Boolean(column.isOptional));
        }
      }
    }
  });

  it('declares pinned on chat_sessions as a non-optional boolean', () => {
    const chatSessions = (schema as any).tables.find(
      (t: any) => t.name === 'chat_sessions',
    );
    const pinned = chatSessions.columns.find((c: any) => c.name === 'pinned');

    expect(pinned).toEqual({name: 'pinned', type: 'boolean'});
  });

  it('version 9 only adds the documents and doc_chunks tables, as in the schema', () => {
    const {steps} = migrationList.find(m => m.toVersion === 9);

    expect(steps.map((step: any) => [step.type, step.table.name])).toEqual([
      ['create_table', 'documents'],
      ['create_table', 'doc_chunks'],
    ]);
    for (const {table} of steps) {
      expect(
        (schema as any).tables.find((t: any) => t.name === table.name),
      ).toEqual(table);
    }
  });

  it('declares the columns of documents and doc_chunks', () => {
    const columnsOf = (name: string) =>
      (schema as any).tables.find((t: any) => t.name === name).columns;

    expect(columnsOf('documents')).toEqual([
      {name: 'title', type: 'string'},
      {name: 'filename', type: 'string'},
      {name: 'mime_type', type: 'string'},
      {name: 'file_path', type: 'string'},
      {name: 'page_count', type: 'number'},
      {name: 'chunk_count', type: 'number'},
      {name: 'embedding_model_id', type: 'string', isOptional: true},
      {name: 'status', type: 'string'},
      {name: 'created_at', type: 'number'},
      {name: 'updated_at', type: 'number'},
    ]);
    expect(columnsOf('doc_chunks')).toEqual([
      {name: 'document_id', type: 'string', isIndexed: true},
      {name: 'page', type: 'number'},
      {name: 'chunk_index', type: 'number'},
      {name: 'char_start', type: 'number'},
      {name: 'char_end', type: 'number'},
      {name: 'text', type: 'string'},
      {name: 'created_at', type: 'number'},
    ]);
  });
});
