import {randomUUID} from 'crypto';

import * as RNFS from '@dr.pogodin/react-native-fs';

import {documentRepository} from '../../../repositories/DocumentRepository';
import {EmbeddingMemoryError, LocalEmbedder} from '../embed';
import {
  DocumentIndexer,
  EmptyDocumentError,
  type SearchModel,
} from '../indexer';

// The real database, see `DocumentRepository.test.ts`.
jest.mock('@nozbe/watermelondb', () => ({
  ...jest.requireActual('../../../../node_modules/@nozbe/./watermelondb'),
  ...jest.requireActual(
    '../../../../node_modules/@nozbe/./watermelondb/decorators',
  ),
}));
jest.mock('../../../database', () =>
  jest.requireActual('../../../../jest/realDatabase'),
);

const database = jest.requireMock('../../../database').getDocumentsDatabase();

const TOPICS = ['battery', 'screen', 'price'];
const E5: SearchModel = {
  modelPath: '/models/e5.gguf',
  candidateId: 'multilingual-e5-small',
};
const BGE: SearchModel = {
  modelPath: '/models/bge.gguf',
  candidateId: 'bge-small-en-v1.5',
};

const vectorError = (code: string) => Object.assign(new Error(code), {code});

const nextTick = () => new Promise(resolve => setImmediate(resolve));

/** Counts the topics in a text, and refuses a 2nd call like the real engine. */
function makeEngine() {
  const engine = {
    /** What the memory check says about loading the model. */
    memory: 'fits',
    busy: false,
    embedded: [] as string[],
    tokensOf: (text: string) => text.split(/\s+/).filter(Boolean),
    /** Called with each text before its vector is made. */
    onEmbed: async (_text: string) => {},
    loads: 0,
    releases: 0,
  };
  const alone = async <T>(result: () => T | Promise<T>) => {
    if (engine.busy) {
      throw new Error('Context is busy');
    }
    engine.busy = true;
    try {
      await nextTick();
      return await result();
    } finally {
      engine.busy = false;
    }
  };
  const embedder = new LocalEmbedder({
    checkMemory: async () => ({kind: 'checked', status: engine.memory}) as any,
    initContext: async () => {
      engine.loads += 1;
      return {
        tokenize: text => alone(() => ({tokens: engine.tokensOf(text)}) as any),
        embedding: text =>
          alone(async () => {
            engine.embedded.push(text);
            await engine.onEmbed(text);
            const counts = TOPICS.map(topic => text.split(topic).length - 1);
            return {embedding: [...counts, 0.01]};
          }),
        release: async () => {
          engine.releases += 1;
        },
      };
    },
  });
  return {engine, embedder};
}

function makeVectorIndex() {
  const files = new Map<string, {dim: number; values: number[]}>();
  return {
    files,
    writeIndex: jest.fn(
      async (docId: string, dim: number, values: readonly number[]) => {
        files.set(docId, {dim, values: [...values]});
      },
    ),
    deleteIndex: jest.fn(async (docId: string) => files.delete(docId)),
    search: jest.fn(
      async (
        docIds: readonly string[],
        query: readonly number[],
        topK: number,
      ) =>
        docIds
          .flatMap(docId => {
            const file = files.get(docId);
            if (!file) {
              throw vectorError('E_VECTOR_MISSING');
            }
            const count = file.values.length / file.dim;
            return Array.from({length: count}, (_, index) => ({
              docId,
              index,
              score: query.reduce(
                (sum, q, i) => sum + q * file.values[index * file.dim + i],
                0,
              ),
            }));
          })
          .sort((a, b) => b.score - a.score)
          .slice(0, topK),
    ),
  };
}

describe('DocumentIndexer', () => {
  /** The pages of each file, by its path. */
  let files: Record<string, string[]>;
  let readText: jest.Mock;
  let stopReading: jest.Mock;
  let vectorIndex: ReturnType<typeof makeVectorIndex>;
  let engine: ReturnType<typeof makeEngine>['engine'];
  let indexer: DocumentIndexer;

  const importFile = (name: string, pages?: string[], model = E5) => {
    if (pages) {
      files[`content://${name}`] = pages;
    }
    return indexer.importDocument(
      {uri: `content://${name}`, name, mimeType: 'application/pdf'},
      model,
    );
  };
  const importReady = async (name: string, pages: string[], model = E5) =>
    (await importFile(name, pages, model))!;
  const chunksOf = async (docId: string) => {
    const keys = Array.from({length: 500}, (_, chunkIndex) => ({
      docId,
      chunkIndex,
    }));
    const rows = await documentRepository.readChunks(keys);
    return rows.sort((a, b) => a.chunkIndex - b.chunkIndex);
  };
  const expectNothingLeft = async () => {
    expect(await documentRepository.getDocuments()).toEqual([]);
    expect(
      await database.collections.get('doc_chunks').query().fetchCount(),
    ).toBe(0);
    expect(vectorIndex.files.size).toBe(0);
    expect(
      Object.keys(files).filter(path => !path.startsWith('content:')),
    ).toEqual([]);
    expect(engine.releases).toBe(engine.loads);
  };

  beforeEach(async () => {
    await database.write(() => database.unsafeResetDatabase());
    files = {};
    jest.mocked(RNFS.copyFile).mockImplementation(async (from, to) => {
      if (!files[from]) {
        throw new Error('The file is gone');
      }
      files[to] = files[from];
    });
    jest.mocked(RNFS.moveFile).mockImplementation(async (from, to) => {
      files[to] = files[from];
      delete files[from];
    });
    jest.mocked(RNFS.exists).mockImplementation(async path => path in files);
    jest.mocked(RNFS.unlink).mockImplementation(async path => {
      delete files[path];
    });
    readText = jest.fn(async (path: string) => {
      if (!files[path]) {
        throw new Error('The file is gone');
      }
      const pages = files[path].map((text, i) => ({page: i + 1, text}));
      return pages.some(({text}) => text)
        ? {pages}
        : {pages, notice: 'This file has no text.'};
    });
    stopReading = jest.fn();
    vectorIndex = makeVectorIndex();
    const made = makeEngine();
    engine = made.engine;
    indexer = new DocumentIndexer({
      repository: documentRepository,
      vectorIndex,
      embedder: made.embedder,
      readText,
      stopReading,
    });
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('copies a picked file into the app and makes it ready', async () => {
    const progress: number[] = [];
    files['content://7'] = ['The battery is big.', '', 'The price is low.'];
    const document = (await indexer.importDocument(
      {uri: 'content://7', name: 'My.Phone.PDF', mimeType: 'application/pdf'},
      E5,
      done => progress.push(done),
    ))!;

    expect(document).toMatchObject({
      title: 'My.Phone',
      filename: 'My.Phone.PDF',
      filePath: `documents/${document.id}.pdf`,
      status: 'ready',
      embeddingModelId: 'multilingual-e5-small',
      pageCount: 3,
      chunkCount: 2,
    });
    expect(readText).toHaveBeenCalledWith(
      `${RNFS.DocumentDirectoryPath}/${document.filePath}`,
      'application/pdf',
    );
    // The number of a chunk goes on over the pages, like its vector.
    expect(await chunksOf(document.id)).toMatchObject([
      {chunkIndex: 0, page: 1, text: 'The battery is big.'},
      {chunkIndex: 1, page: 3, text: 'The price is low.'},
    ]);
    const [, dim, values] = vectorIndex.writeIndex.mock.calls[0];
    expect(dim).toBe(4);
    expect(Array.isArray(values)).toBe(true);
    expect(values).toHaveLength(8);
    expect(progress).toEqual([19 / 36, 1]);
    expect([engine.loads, engine.releases]).toEqual([1, 1]);
  });

  it('cuts a chunk that is too long for the model and loses no text', async () => {
    const page = Array.from({length: 300}, (_, i) => `word${i}`).join(' ');
    const document = await importReady('long.pdf', ['Intro.', page], {
      ...E5,
      nCtx: 53,
    });

    const chunks = await chunksOf(document.id);
    expect(chunks.length).toBeGreaterThan(6);
    expect(vectorIndex.files.get(document.id)!.values).toHaveLength(
      chunks.length * 4,
    );
    const [, ...cut] = chunks;
    for (const {charStart, charEnd, text} of cut) {
      expect(page.slice(charStart, charEnd)).toBe(text);
    }
    expect(cut[0].charStart).toBe(0);
    cut.slice(1).forEach(({charStart}, i) => {
      expect(charStart).toBeGreaterThan(cut[i].charStart);
      expect(charStart).toBeLessThanOrEqual(cut[i].charEnd + 1);
    });
    expect(cut[cut.length - 1].charEnd).toBe(page.length);
    // 53 places: 2 for the start and the end, and the engine wants 1 more.
    for (const text of engine.embedded) {
      expect(text.split(' ').length).toBeLessThanOrEqual(50);
    }
  });

  it('cuts a page of numbers without a space until each part fits', async () => {
    engine.tokensOf = text => [...text];
    const page = '10.8,'.repeat(200);
    const document = await importReady('numbers.pdf', [page], {
      ...E5,
      nCtx: 53,
    });

    const chunks = await chunksOf(document.id);
    expect(chunks[0].charStart).toBe(0);
    chunks.slice(1).forEach(({charStart}, i) => {
      expect(charStart).toBeLessThanOrEqual(chunks[i].charEnd);
    });
    expect(chunks[chunks.length - 1].charEnd).toBe(page.length);
    // 53 places: 3 are taken, see above.
    for (const text of engine.embedded) {
      expect(text.length).toBeLessThanOrEqual(50);
    }
  });

  it('tells about a new document before it is copied', async () => {
    const events: string[] = [];
    files['content://a.pdf'] = ['battery'];
    const copy = jest.mocked(RNFS.copyFile).getMockImplementation()!;
    jest.mocked(RNFS.copyFile).mockImplementation(async (from, to) => {
      events.push('copy');
      await copy(from, to);
    });
    const document = await indexer.importDocument(
      {uri: 'content://a.pdf', name: 'a.pdf', mimeType: 'application/pdf'},
      E5,
      done => events.push(`${done}`),
      created => events.push(`${created.title} is ${created.status}`),
    );
    expect(events).toEqual(['a is indexing', 'copy', '1']);
    expect(document?.status).toBe('ready');
  });

  it('keeps nothing of a file without text and says why', async () => {
    await expect(importFile('scan.pdf', ['', ''])).rejects.toEqual(
      new EmptyDocumentError('This file has no text.'),
    );
    await expectNothingLeft();
  });

  it('keeps nothing of a file that can not be copied', async () => {
    await expect(importFile('gone.pdf')).rejects.toThrow('The file is gone');
    await expectNothingLeft();
  });

  it('never indexes half a file, also not for a question during the copy', async () => {
    jest.mocked(RNFS.copyFile).mockImplementation(async (from, to) => {
      const [{id}] = await documentRepository.getDocuments();
      files[to] = files[from].slice(0, 1);
      expect(await indexer.findChunks('battery', [id], E5)).toEqual({
        chunks: [],
        skipped: [{id, error: expect.any(Error)}],
      });
      files[to] = files[from];
    });
    const document = await importReady('a.pdf', ['battery', 'price']);
    expect(document).toMatchObject({status: 'ready', chunkCount: 2});
  });

  it('keeps nothing of a file that is deleted during the copy', async () => {
    jest.mocked(RNFS.copyFile).mockImplementation(async (from, to) => {
      const [{id}] = await documentRepository.getDocuments();
      await indexer.deleteDocument(id);
      files[to] = files[from];
    });
    expect(await importFile('a.pdf', ['battery'])).toBeNull();

    jest.mocked(RNFS.copyFile).mockImplementation(async () => {
      const [{id}] = await documentRepository.getDocuments();
      await indexer.deleteDocument(id);
      throw new Error('The copy was stopped');
    });
    expect(await importFile('b.pdf', ['battery'])).toBeNull();
    await expectNothingLeft();
  });

  it('keeps nothing when the search model does not load', async () => {
    indexer = new DocumentIndexer({
      repository: documentRepository,
      vectorIndex,
      embedder: new LocalEmbedder({
        checkMemory: async () => ({kind: 'unknown'}) as any,
        initContext: async () => {
          throw new Error('No memory');
        },
      }),
      readText,
      stopReading,
    });
    await expect(importFile('a.pdf', ['battery'])).rejects.toThrow('No memory');
    await expectNothingLeft();
  });

  it('stops the reading of a scan when the document is deleted (#44)', async () => {
    let stopped: (reason: Error) => void = () => {};
    stopReading.mockImplementation(() => stopped(new Error('Stopped')));
    readText.mockImplementation(async () => {
      const reading = new Promise<never>((_, reject) => {
        stopped = reject;
      });
      const [{id}] = await documentRepository.getDocuments();
      await indexer.deleteDocument(id);
      return reading;
    });
    expect(await importFile('scan.pdf', ['battery'])).toBeNull();
    expect(stopReading).toHaveBeenCalledWith(readText.mock.calls[0][0]);
    await expectNothingLeft();
  });

  it('stops without an error when the document is deleted', async () => {
    engine.onEmbed = async () => {
      const [{id}] = await documentRepository.getDocuments();
      await indexer.deleteDocument(id);
    };
    expect(await importFile('a.pdf', ['battery', 'price'])).toBeNull();
    expect(engine.embedded).toHaveLength(1);
    await expectNothingLeft();
  });

  it('leaves no vectors of a document that is deleted at the last moment', async () => {
    const write = vectorIndex.writeIndex.getMockImplementation()!;
    vectorIndex.writeIndex.mockImplementation(async (docId, dim, values) => {
      await indexer.deleteDocument(docId);
      await write(docId, dim, values);
    });
    expect(await importFile('a.pdf', ['battery'])).toBeNull();
    await expectNothingLeft();
  });

  describe('files of deleted documents (#426)', () => {
    const DIR = RNFS.DocumentDirectoryPath;
    const GONE = '0b1f7a52-3c4d-4e5f-8a9b-0c1d2e3f4a5b';
    const onPhone = () =>
      Object.keys(files).filter(path => path.startsWith(DIR));

    beforeEach(() => {
      // Ids as on the phone: they are in the names of the files.
      jest
        .spyOn(jest.requireMock('uuid'), 'v4')
        .mockImplementation(() => randomUUID());
      jest
        .mocked(RNFS.exists)
        .mockImplementation(
          async path =>
            path in files || [`${DIR}/documents`, `${DIR}/rag`].includes(path),
        );
      jest.mocked(RNFS.readDir).mockImplementation(async folder => {
        const names =
          folder === `${DIR}/rag`
            ? [...vectorIndex.files.keys()].map(id => `${id}.f32`)
            : onPhone().map(path => path.slice(`${folder}/`.length));
        return names.map(name => ({name})) as any;
      });
    });

    afterEach(() => {
      jest.mocked(jest.requireMock('uuid').v4).mockRestore();
    });

    it('are deleted after the app was closed in between', async () => {
      const kept = await importReady('kept.pdf', ['battery']);
      const gone = await importReady('gone.pdf', ['price']);
      const [keptPath, gonePath] = [kept, gone].map(
        ({filePath}) => `${DIR}/${filePath}`,
      );
      files[`${keptPath}.pages`] = files[`${gonePath}.pages`] = ['saved'];
      files[`${DIR}/documents/${GONE}.pdf.part`] = ['half'];
      files[`${DIR}/documents/${GONE}`] = ['no extension'];
      files[`${DIR}/documents/other.txt`] = ['not a document'];
      // Only the rows are deleted.
      await documentRepository.deleteDocument(gone.id);

      await indexer.deleteLeftovers();
      expect(onPhone().sort()).toEqual(
        [keptPath, `${keptPath}.pages`, `${DIR}/documents/other.txt`].sort(),
      );
      expect([...vectorIndex.files.keys()]).toEqual([kept.id]);
    });

    it('are tried again, and 1 that fails does not stop the others', async () => {
      const paths = ['.docx', '.pdf'].map(
        end => `${DIR}/documents/${GONE}${end}`,
      );
      paths.forEach(path => (files[path] = ['text']));
      vectorIndex.files.set(GONE, {dim: 1, values: [1]});
      jest.mocked(RNFS.unlink).mockRejectedValueOnce(new Error('Busy'));

      await indexer.deleteLeftovers();
      expect(onPhone()).toEqual([paths[0]]);
      expect(vectorIndex.files.size).toBe(0);
      await indexer.deleteLeftovers();
      expect(onPhone()).toEqual([]);
    });

    it('do not include those of an import that starts meanwhile', async () => {
      const list = jest.mocked(RNFS.readDir).getMockImplementation()!;
      let imported: Promise<unknown> | undefined;
      // Its files are there when the clean-up looks, its row came after the start.
      const importOnce = () =>
        (imported ??= importFile('new.pdf', ['battery']));
      jest.mocked(RNFS.readDir).mockImplementation(async folder => {
        await importOnce();
        return list(folder);
      });

      await indexer.deleteLeftovers();
      expect(onPhone()).toHaveLength(1);
      expect(vectorIndex.files.size).toBe(1);
    });

    it('stay when the list can not be read', async () => {
      const path = `${DIR}/documents/${GONE}.pdf`;
      files[path] = ['text'];
      const read = jest
        .spyOn(documentRepository, 'getDocuments')
        .mockRejectedValueOnce(new Error('database'));
      await expect(indexer.deleteLeftovers()).rejects.toThrow('database');
      read.mockRestore();
      expect(onPhone()).toEqual([path]);
    });

    it('are none before the first document', async () => {
      jest.mocked(RNFS.exists).mockResolvedValue(false);
      jest.mocked(RNFS.readDir).mockRejectedValue(new Error('No folder'));
      await expect(indexer.deleteLeftovers()).resolves.toBeUndefined();
    });
  });

  it('finds the parts that answer a question, only in the chosen documents', async () => {
    const phone = await importReady('phone.pdf', ['A screen.', 'A battery.']);
    const other = await importReady('other.pdf', ['battery battery battery']);

    const {chunks, skipped} = await indexer.findChunks(
      'How long does the battery last?',
      [phone.id],
      E5,
    );
    expect(chunks[0]).toMatchObject({
      docId: phone.id,
      chunkIndex: 1,
      page: 2,
      text: 'A battery.',
    });
    expect(chunks.map(({docId}) => docId)).not.toContain(other.id);
    expect(skipped).toEqual([]);
    expect(engine.releases).toBe(engine.loads);
  });

  it('makes the vectors again when another model made them', async () => {
    const {id} = await importReady('a.pdf', ['battery'], BGE);
    const {chunks} = await indexer.findChunks('battery', [id], E5);

    expect(chunks).toHaveLength(1);
    expect(readText).toHaveBeenCalledTimes(2);
    expect((await documentRepository.getDocument(id))?.embeddingModelId).toBe(
      'multilingual-e5-small',
    );
  });

  it('makes a lost index again and leaves the others alone', async () => {
    const lost = await importReady('lost.pdf', ['battery']);
    const good = await importReady('good.pdf', ['screen']);
    vectorIndex.files.delete(lost.id);
    readText.mockClear();

    const {chunks, skipped} = await indexer.findChunks(
      'battery',
      [good.id, lost.id],
      E5,
    );
    expect(chunks.map(({docId}) => docId)).toEqual([lost.id, good.id]);
    expect(skipped).toEqual([]);
    expect(readText).toHaveBeenCalledTimes(1);
  });

  it('gives the chat model the best parts also when none fits the question', async () => {
    const {id} = await importReady('a.pdf', ['battery', 'screen']);
    const {chunks, skipped} = await indexer.findChunks('weather', [id], E5);
    expect(chunks).toHaveLength(2);
    expect(skipped).toEqual([]);
  });

  it('uses the saved text when the file is lost', async () => {
    const page = Array.from({length: 900}, (_, i) => `word${i}`).join(' ');
    const document = await importReady('lost.pdf', [
      'Intro.',
      `${page} battery`,
    ]);
    const before = await chunksOf(document.id);
    expect(before).toHaveLength(4);
    vectorIndex.files.clear();
    delete files[`${RNFS.DocumentDirectoryPath}/${document.filePath}`];

    const {chunks, skipped} = await indexer.findChunks(
      'battery',
      [document.id],
      E5,
    );
    expect(chunks[0]).toMatchObject({page: 2, chunkIndex: 3});
    expect(skipped).toEqual([]);
    expect(await chunksOf(document.id)).toEqual(before);
    expect(await documentRepository.getDocument(document.id)).toEqual(document);

    // A new vector for each text, and 1 progress value for each of them.
    await documentRepository.setStatus(document.id, 'failed');
    const progress: number[] = [];
    await indexer.indexDocument(document.id, E5, done => progress.push(done));
    expect(progress).toHaveLength(4);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(progress[3]).toBe(1);
  });

  it('does not hide a file that can not be read behind its saved text', async () => {
    const {id} = await importReady('a.pdf', ['battery']);
    await documentRepository.setStatus(id, 'failed');
    readText.mockRejectedValue(new Error('This file is damaged'));

    await expect(indexer.indexDocument(id, E5)).rejects.toThrow('damaged');
    expect((await documentRepository.getDocument(id))?.status).toBe('failed');
  });

  it('answers from the other documents when 1 can not be used', async () => {
    const good = await importReady('good.pdf', ['battery']);
    // Its import was cut short before the copy was done.
    const broken = await documentRepository.createDocument({
      id: 'broken',
      title: 'broken',
      filename: 'broken.pdf',
      mimeType: 'application/pdf',
      filePath: 'documents/broken.pdf',
    });

    const {chunks, skipped} = await indexer.findChunks(
      'battery',
      [broken.id, good.id, 'deleted'],
      E5,
    );
    expect(chunks.map(({docId}) => docId)).toEqual([good.id]);
    expect(skipped).toEqual([
      {id: broken.id, error: expect.any(Error)},
      {id: 'deleted'},
    ]);
    expect((await documentRepository.getDocument(broken.id))?.status).toBe(
      'failed',
    );
  });

  it('passes on an error that a new index would not solve', async () => {
    const {id} = await importReady('a.pdf', ['battery']);
    vectorIndex.search.mockRejectedValue(vectorError('E_VECTOR_IO'));
    await expect(indexer.findChunks('battery', [id], E5)).rejects.toThrow(
      'E_VECTOR_IO',
    );
    expect(readText).toHaveBeenCalledTimes(1);
    expect(engine.releases).toBe(engine.loads);
  });

  it('answers a question while another document is being indexed', async () => {
    const ready = await importReady('ready.pdf', ['battery']);
    let imported = false;
    const importing = importFile('new.pdf', Array(20).fill('screen')).then(
      document => {
        imported = true;
        return document;
      },
    );
    while (engine.embedded.length < 3) {
      await nextTick();
    }
    const {chunks} = await indexer.findChunks('battery', [ready.id], E5);

    expect(chunks[0].docId).toBe(ready.id);
    expect(imported).toBe(false);
    expect((await importing)?.chunkCount).toBe(20);
    // The question used the model of the import and did not take it away.
    expect([engine.loads, engine.releases]).toEqual([2, 2]);
  });

  it('waits for a document that is being indexed and does that once', async () => {
    const importing = importFile('new.pdf', ['battery', 'screen']);
    while (engine.embedded.length < 1) {
      await nextTick();
    }
    const [{id}] = await documentRepository.getDocuments();
    const {chunks} = await indexer.findChunks('battery', [id], E5);

    expect(chunks).toHaveLength(2);
    expect((await importing)?.status).toBe('ready');
    expect(readText).toHaveBeenCalledTimes(1);
  });

  it('says that a document failed when its chunks can not be saved', async () => {
    const {id} = await importReady('a.pdf', ['battery'], BGE);
    vectorIndex.writeIndex.mockImplementationOnce(async () => {
      jest
        .spyOn(database.adapter.underlyingAdapter, 'batch')
        .mockImplementationOnce((_operations: unknown, callback: any) =>
          callback({error: new Error('Phone is full')}),
        );
    });
    await expect(indexer.indexDocument(id, E5)).rejects.toThrow(
      'Phone is full',
    );
    expect((await documentRepository.getDocument(id))?.status).toBe('failed');

    expect(await indexer.indexDocument(id, E5)).toBe(true);
    expect((await documentRepository.getDocument(id))?.status).toBe('ready');
  });

  it('deletes the saved pages with their document', async () => {
    const {id, filePath} = await importReady('a.pdf', ['battery']);
    files[`${RNFS.DocumentDirectoryPath}/${filePath}.pages`] = ['battery'];
    await indexer.deleteDocument(id);
    await expectNothingLeft();
  });

  describe('texts that belong to no document (#728)', () => {
    it('get their vectors in order, without a prefix, in tight memory', async () => {
      engine.memory = 'tight';
      const embedded = await indexer.embedTexts(['battery', 'a price'], E5);
      expect(engine.embedded).toEqual(['battery', 'a price']);
      expect(embedded?.map(({tokenCount}) => tokenCount)).toEqual([3, 4]);
      expect(embedded?.[0].vector[0]).toBeCloseTo(1);
      expect(embedded?.[1].vector[2]).toBeCloseTo(1);
      expect(engine.releases).toBe(1);
    });

    it('wait for a document that is being prepared', async () => {
      const [document, embedded] = await Promise.all([
        importFile('a.pdf', ['battery', 'screen']),
        indexer.embedTexts(['price', 'screen'], E5),
      ]);
      expect(document?.status).toBe('ready');
      expect(embedded).toHaveLength(2);
      expect(engine.releases).toBe(engine.loads);
    });

    it('are refused when 1 is too long, and the model is freed', async () => {
      const long = 'word '.repeat(600);
      await expect(
        indexer.embedTexts(['battery', long], E5),
      ).rejects.toMatchObject({name: 'TextTooLongError', index: 1});
      expect(engine.releases).toBe(1);
    });

    it('stop between 2 texts', async () => {
      const controller = new AbortController();
      engine.onEmbed = async () => controller.abort();
      expect(
        await indexer.embedTexts(['battery', 'price'], E5, controller.signal),
      ).toBeNull();
      expect(engine.embedded).toEqual(['battery']);
      expect(engine.releases).toBe(1);
    });
  });

  it('loads the model in tight memory for a question only', async () => {
    const {id} = await importReady('a.pdf', ['battery', 'screen']);
    engine.memory = 'tight';
    const {chunks} = await indexer.findChunks('battery', [id], E5);
    expect(chunks[0].text).toBe('battery');
    await expect(importFile('b.pdf', ['price'])).rejects.toThrow(
      EmbeddingMemoryError,
    );
    engine.memory = 'wont_fit';
    await expect(indexer.findChunks('battery', [id], E5)).rejects.toThrow(
      EmbeddingMemoryError,
    );
  });

  it('keeps files that found too little memory, and prepares them later', async () => {
    engine.memory = 'tight';
    for (const name of ['a', 'b']) {
      await expect(importFile(`${name}.pdf`, [name])).rejects.toThrow(
        EmbeddingMemoryError,
      );
    }
    const waiting = await documentRepository.getDocuments();
    expect(waiting.map(({status}) => status)).toEqual(['indexing', 'indexing']);

    engine.memory = 'fits';
    for (const {id} of waiting) {
      expect(await indexer.indexDocument(id, E5)).toBe(true);
      expect(await chunksOf(id)).toHaveLength(1);
    }
  });

  it('keeps nothing of a file that was deleted before it found too little memory', async () => {
    engine.memory = 'wont_fit';
    const move = jest.mocked(RNFS.moveFile).getMockImplementation()!;
    jest
      .mocked(RNFS.moveFile)
      .mockImplementationOnce(async (source, target) => {
        await move(source, target);
        const [{id}] = await documentRepository.getDocuments();
        await indexer.deleteDocument(id);
      });
    expect(await importFile('a.pdf', ['battery'])).toBeNull();
    await expectNothingLeft();
  });

  it('refuses an import in tight memory while a question uses the model', async () => {
    const {id} = await importReady('a.pdf', ['battery', 'screen']);
    engine.memory = 'tight';
    let imported: Promise<unknown> | undefined;
    engine.onEmbed = async () => {
      imported ??= importFile('b.pdf', ['price']).catch(error => error);
    };
    const {chunks} = await indexer.findChunks('battery', [id], E5);
    expect(chunks[0].text).toBe('battery');
    expect(await imported).toBeInstanceOf(EmbeddingMemoryError);
    expect(engine.releases).toBe(engine.loads);
  });

  it('prepares a document again for a question in tight memory', async () => {
    const {id} = await importReady('a.pdf', ['battery', 'screen'], BGE);
    engine.memory = 'tight';
    const {chunks} = await indexer.findChunks('battery', [id], E5);
    expect(chunks[0].text).toBe('battery');
  });

  it('stops preparing a document when the question is stopped, and does it for the next one', async () => {
    const {id} = await importReady('a.pdf', ['battery', 'screen'], BGE);
    engine.embedded = [];
    const stop = new AbortController();
    engine.onEmbed = async () => stop.abort();
    const ask = (signal?: AbortSignal) =>
      indexer.findChunks('battery', [id], E5, undefined, signal);

    expect(await ask(stop.signal)).toEqual({chunks: [], skipped: []});
    expect(engine.embedded).toEqual(['passage: battery']);
    // Not `failed`: that would show an error that the user did not cause.
    expect((await documentRepository.getDocument(id))?.status).toBe('indexing');
    expect(engine.releases).toBe(engine.loads);

    engine.onEmbed = async () => {};
    expect((await ask()).chunks[0].text).toBe('battery');
  });

  it('calls no document failed that a stopped question did not try', async () => {
    const lost = await importReady('a.pdf', ['battery']);
    const next = await importReady('b.pdf', ['screen']);
    vectorIndex.files.clear();
    const stop = new AbortController();
    engine.onEmbed = async text => {
      if (text.startsWith('passage')) {
        stop.abort();
      }
    };
    const ids = [lost.id, next.id];
    await indexer.findChunks('battery', ids, E5, undefined, stop.signal);
    const documents = await documentRepository.getDocuments();
    expect(new Map(documents.map(({id, status}) => [id, status]))).toEqual(
      new Map([
        [lost.id, 'indexing'],
        [next.id, 'ready'],
      ]),
    );
  });

  it('can go on with a document whose turn came after the stop', async () => {
    const lost = await importReady('a.pdf', ['battery']);
    vectorIndex.files.clear();
    vectorIndex.search.mockClear();
    let endReading: (() => void) | undefined;
    readText.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          endReading = () => resolve({pages: [{page: 1, text: 'screen'}]});
        }),
    );
    const importing = importFile('b.pdf', ['screen']);
    while (!endReading) {
      await nextTick();
    }
    const stop = new AbortController();
    const asking = indexer.findChunks(
      'battery',
      [lost.id],
      E5,
      undefined,
      stop.signal,
    );
    while (vectorIndex.search.mock.calls.length < 2) {
      await nextTick();
    }
    stop.abort();
    endReading();
    await Promise.all([importing, asking]);
    expect((await documentRepository.getDocument(lost.id))?.status).toBe(
      'indexing',
    );
  });

  it('does not start on a document after the question is stopped', async () => {
    const {id} = await importReady('a.pdf', ['battery'], BGE);
    const stop = new AbortController();
    stop.abort();
    expect(await indexer.indexDocument(id, E5, undefined, stop.signal)).toBe(
      false,
    );
    expect(
      await indexer.findChunks('battery', [id], E5, undefined, stop.signal),
    ).toEqual({chunks: [], skipped: []});
    expect((await documentRepository.getDocument(id))?.status).toBe('ready');
  });

  it('never mixes the vectors of 2 models in 1 document', async () => {
    const {id} = await importReady('a.pdf', ['battery', 'screen'], BGE);
    await documentRepository.setStatus(id, 'failed');
    engine.onEmbed = async () => {
      engine.onEmbed = async () => {};
      // Someone asks a question with the other model in the meantime.
      indexer.findChunks('battery', [], E5).catch(() => {});
    };
    await expect(indexer.indexDocument(id, BGE)).rejects.toThrow(
      'The search model bge-small-en-v1.5 is not loaded',
    );
    expect((await documentRepository.getDocument(id))?.status).toBe('failed');
  });

  it('returns nothing and skips retrying search when stopped while repairing the last broken index', async () => {
    const good = await importReady('good.pdf', ['screen']);
    const lost = await importReady('lost.pdf', ['battery']);
    vectorIndex.files.delete(lost.id);
    engine.embedded = [];
    const stop = new AbortController();
    engine.onEmbed = async text => {
      if (text.startsWith('passage')) {
        stop.abort();
      }
    };

    const result = await indexer.findChunks(
      'battery',
      [good.id, lost.id],
      E5,
      undefined,
      stop.signal,
    );
    expect(result).toEqual({chunks: [], skipped: []});
    expect(
      engine.embedded.filter(text => text.startsWith('query:')),
    ).toHaveLength(1);
    expect((await documentRepository.getDocument(lost.id))?.status).toBe(
      'indexing',
    );
    expect((await documentRepository.getDocument(good.id))?.status).toBe(
      'ready',
    );
  });

  it('returns no skipped documents when stopped while repairing an earlier broken index', async () => {
    const lost = await importReady('a.pdf', ['battery']);
    const next = await importReady('b.pdf', ['screen']);
    vectorIndex.files.clear();
    const stop = new AbortController();
    engine.onEmbed = async text => {
      if (text.startsWith('passage')) {
        stop.abort();
      }
    };

    const result = await indexer.findChunks(
      'battery',
      [lost.id, next.id],
      E5,
      undefined,
      stop.signal,
    );
    expect(result).toEqual({chunks: [], skipped: []});
  });

  it('stops before embedding or failing when stopped while reading document text', async () => {
    const doc = await importReady('scan.pdf', ['battery'], BGE);
    engine.embedded = [];
    const stop = new AbortController();
    readText.mockImplementationOnce(async () => {
      stop.abort();
      return {pages: [{page: 1, text: 'battery'}]};
    });

    expect(
      await indexer.indexDocument(doc.id, E5, undefined, stop.signal),
    ).toBe(false);
    expect(engine.embedded).toEqual([]);
    expect((await documentRepository.getDocument(doc.id))?.status).toBe(
      'indexing',
    );

    const emptyStop = new AbortController();
    readText.mockImplementationOnce(async () => {
      emptyStop.abort();
      return {pages: [{page: 1, text: ''}], notice: 'This file has no text.'};
    });
    expect(
      await indexer.indexDocument(doc.id, E5, undefined, emptyStop.signal),
    ).toBe(false);
    expect((await documentRepository.getDocument(doc.id))?.status).toBe(
      'indexing',
    );
  });

  it('skips vector search and returns nothing when stopped while embedding the query', async () => {
    const good = await importReady('good.pdf', ['battery']);
    vectorIndex.search.mockClear();
    const stop = new AbortController();
    engine.onEmbed = async text => {
      if (text.startsWith('query:')) {
        stop.abort();
      }
    };

    const result = await indexer.findChunks(
      'battery',
      [good.id],
      E5,
      undefined,
      stop.signal,
    );
    expect(result).toEqual({chunks: [], skipped: []});
    expect(vectorIndex.search).not.toHaveBeenCalled();
  });
});
