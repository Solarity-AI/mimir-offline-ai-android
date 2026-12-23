import {documentRepository} from '../DocumentRepository';

// Real WatermelonDB on its in-memory database instead of the mock: the "/./"
// keeps the name mapper in jest.config.js from replacing these paths.
jest.mock('@nozbe/watermelondb', () => ({
  ...jest.requireActual('../../../node_modules/@nozbe/./watermelondb'),
  ...jest.requireActual(
    '../../../node_modules/@nozbe/./watermelondb/decorators',
  ),
}));

jest.mock('../../database', () =>
  jest.requireActual('../../../jest/realDatabase'),
);

const database = jest.requireMock('../../database').getDocumentsDatabase();

const chunk = (page: number, text: string) => ({
  page,
  charStart: 0,
  charEnd: text.length,
  text,
});

const create = (id: string) =>
  documentRepository.createDocument({
    id,
    title: `Title of ${id}`,
    filename: `${id}.pdf`,
    mimeType: 'application/pdf',
    filePath: `documents/${id}.pdf`,
  });

const index = (texts: string[], embeddingModelId = 'bge-small-en-v1.5') => ({
  pageCount: texts.length,
  embeddingModelId,
  chunks: texts.map((text, i) => chunk(i + 1, text)),
});

const allChunks = () =>
  database.collections.get('doc_chunks').query().fetchCount();

const textsOf = async (docId: string, count: number) =>
  (
    await documentRepository.readChunks(
      Array.from({length: count}, (_, chunkIndex) => ({docId, chunkIndex})),
    )
  )
    .sort((a, b) => a.chunkIndex - b.chunkIndex)
    .map(({text}) => text);

describe('DocumentRepository', () => {
  beforeEach(() => database.write(() => database.unsafeResetDatabase()));

  it('keeps the id of a new document and says that it is being indexed', async () => {
    const created = await create('doc-a');

    expect(created).toMatchObject({
      id: 'doc-a',
      title: 'Title of doc-a',
      filename: 'doc-a.pdf',
      filePath: 'documents/doc-a.pdf',
      status: 'indexing',
      chunkCount: 0,
      embeddingModelId: null,
    });
    expect(await documentRepository.getDocument('doc-a')).toEqual(created);
    expect(await documentRepository.getDocument('other')).toBeNull();
  });

  it('lists the newest document first', async () => {
    const now = jest.spyOn(Date, 'now');
    now.mockReturnValue(1_000);
    await create('old');
    now.mockReturnValue(2_000);
    await create('new');
    now.mockRestore();

    const ids = (await documentRepository.getDocuments()).map(({id}) => id);
    expect(ids).toEqual(['new', 'old']);
  });

  it('numbers the chunks over the whole document and makes it ready', async () => {
    await create('doc-a');

    expect(
      await documentRepository.saveIndex('doc-a', {
        pageCount: 2,
        embeddingModelId: 'multilingual-e5-small',
        chunks: [
          chunk(1, ' first '),
          chunk(1, 'second'),
          chunk(2, 'on the next page'),
        ],
      }),
    ).toBe(true);

    expect(await documentRepository.getDocument('doc-a')).toMatchObject({
      status: 'ready',
      pageCount: 2,
      chunkCount: 3,
      embeddingModelId: 'multilingual-e5-small',
    });
    const rows = await documentRepository.readChunks([
      {docId: 'doc-a', chunkIndex: 2},
      {docId: 'doc-a', chunkIndex: 0},
      {docId: 'doc-a', chunkIndex: 9},
    ]);
    expect(rows.sort((a, b) => a.chunkIndex - b.chunkIndex)).toEqual([
      // The offsets of a chunk only fit its text when the spaces stay.
      {docId: 'doc-a', chunkIndex: 0, ...chunk(1, ' first ')},
      {docId: 'doc-a', chunkIndex: 2, ...chunk(2, 'on the next page')},
    ]);
  });

  it('replaces the old chunks when a document is indexed again', async () => {
    await create('doc-a');
    await documentRepository.saveIndex('doc-a', index(['one', 'two', 'three']));

    await documentRepository.setStatus('doc-a', 'indexing');
    await documentRepository.saveIndex('doc-a', index(['uno', 'dos']));

    expect(await textsOf('doc-a', 3)).toEqual(['uno', 'dos']);
    expect(await allChunks()).toBe(2);
  });

  it('keeps the old chunks when saving the new ones fails', async () => {
    await create('doc-a');
    await documentRepository.saveIndex('doc-a', index(['one', 'two']));
    await documentRepository.setStatus('doc-a', 'indexing');

    const batch = jest
      .spyOn(database.adapter.underlyingAdapter, 'batch')
      .mockImplementationOnce((_operations: unknown, callback: any) =>
        callback({error: new Error('database or disk is full')}),
      );
    await expect(
      documentRepository.saveIndex('doc-a', index(['uno'])),
    ).rejects.toThrow('disk is full');
    batch.mockRestore();

    expect(await textsOf('doc-a', 2)).toEqual(['one', 'two']);
    // WatermelonDB keeps the failed change in memory, so this has to follow.
    expect(await documentRepository.setStatus('doc-a', 'failed')).toBe(true);
    expect((await documentRepository.getDocument('doc-a'))?.status).toBe(
      'failed',
    );
  });

  it('reads the chunks of several documents at once', async () => {
    await create('doc-a');
    await create('doc-b');
    await documentRepository.saveIndex('doc-a', index(['a0', 'a1']));
    await documentRepository.saveIndex('doc-b', index(['b0', 'b1']));

    const rows = await documentRepository.readChunks([
      {docId: 'doc-a', chunkIndex: 1},
      {docId: 'doc-b', chunkIndex: 0},
    ]);

    // Not a1, a0, b1 and b0: each position belongs to its own document.
    expect(rows.map(({text}) => text).sort()).toEqual(['a1', 'b0']);
    expect(await documentRepository.readChunks([])).toEqual([]);
  });

  it('reads all chunks of 1 document in their order', async () => {
    const texts = Array.from({length: 12}, (_, i) => `text ${i}`);
    for (const id of ['doc-a', 'doc-b']) {
      await create(id);
      await documentRepository.saveIndex(id, index(texts));
    }

    const chunks = await documentRepository.readAllChunks('doc-a');
    expect(chunks.map(({text}) => text)).toEqual(texts);
    expect(chunks[11]).toEqual({
      docId: 'doc-a',
      chunkIndex: 11,
      ...chunk(12, 'text 11'),
    });
    expect(await documentRepository.readAllChunks('other')).toEqual([]);
  });

  it('deletes a document with all of its chunks and nothing else', async () => {
    await create('doc-a');
    await create('doc-b');
    await documentRepository.saveIndex('doc-a', index(['a0', 'a1']));
    await documentRepository.saveIndex('doc-b', index(['b0']));

    const deleted = await documentRepository.deleteDocument('doc-a');

    expect(deleted?.filePath).toBe('documents/doc-a.pdf');
    expect(await documentRepository.getDocument('doc-a')).toBeNull();
    expect(await allChunks()).toBe(1);
    expect(await textsOf('doc-b', 1)).toEqual(['b0']);
    expect(await documentRepository.deleteDocument('doc-a')).toBeNull();
  });

  it('saves nothing for a document that was deleted in the meantime', async () => {
    await create('doc-a');
    await documentRepository.deleteDocument('doc-a');

    expect(await documentRepository.saveIndex('doc-a', index(['late']))).toBe(
      false,
    );
    expect(await documentRepository.setStatus('doc-a', 'failed')).toBe(false);
    expect(await allChunks()).toBe(0);
  });
});
