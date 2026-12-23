import schema from '../../schema';
import {DocChunk, Document} from '..';

// Real WatermelonDB code instead of the mock: the "/./" keeps the name mapper
// in jest.config.js from replacing these paths.
jest.mock('@nozbe/watermelondb', () => ({
  Model: jest.requireActual(
    '../../../../node_modules/@nozbe/./watermelondb/Model',
  ).default,
  ...jest.requireActual(
    '../../../../node_modules/@nozbe/./watermelondb/Schema',
  ),
  ...jest.requireActual(
    '../../../../node_modules/@nozbe/./watermelondb/decorators',
  ),
}));

/** The row a new record of this model would write. */
function newRow(model: any, values: Record<string, unknown>) {
  const collection = {
    schema: (schema as any).tables[model.table],
    database: {experimentalIsVerbose: false},
  };
  return model._prepareCreate(collection, (record: any) =>
    Object.assign(record, values),
  );
}

const now = 1_700_000_000_000;

describe('document models', () => {
  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(now);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('Document writes and reads every column of documents', () => {
    const values = {
      title: 'Manual',
      filename: ' manual .pdf',
      mimeType: 'application/pdf',
      filePath: '/files/rag/ manual .pdf',
      pageCount: 12,
      chunkCount: 40,
      embeddingModelId: 'bge-small-en-v1.5',
      status: 'ready',
    };
    const record = newRow(Document, values);

    expect(Document.table).toBe('documents');
    expect(record).toMatchObject({...values, createdAt: now, updatedAt: now});
    expect(record._raw).toMatchObject({
      title: 'Manual',
      filename: ' manual .pdf',
      mime_type: 'application/pdf',
      file_path: '/files/rag/ manual .pdf',
      page_count: 12,
      chunk_count: 40,
      embedding_model_id: 'bge-small-en-v1.5',
      status: 'ready',
      created_at: now,
      updated_at: now,
    });
  });

  it('DocChunk writes and reads every column of doc_chunks, text untrimmed', () => {
    const values = {
      documentId: 'doc-1',
      page: 3,
      chunkIndex: 7,
      charStart: 100,
      charEnd: 110,
      text: ' 8 chars \n',
    };
    const record = newRow(DocChunk, values);

    expect(DocChunk.table).toBe('doc_chunks');
    expect(record).toMatchObject({...values, createdAt: now});
    expect(record._raw).toMatchObject({
      document_id: 'doc-1',
      page: 3,
      chunk_index: 7,
      char_start: 100,
      char_end: 110,
      text: ' 8 chars \n',
      created_at: now,
    });
  });

  it('links a document to its chunks by document_id', () => {
    expect(Document.associations).toEqual({
      doc_chunks: {type: 'has_many', foreignKey: 'document_id'},
    });
    expect(DocChunk.associations).toEqual({
      documents: {type: 'belongs_to', key: 'document_id'},
    });
  });
});
