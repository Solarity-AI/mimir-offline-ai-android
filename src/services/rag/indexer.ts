import * as RNFS from '@dr.pogodin/react-native-fs';
import {v4 as uuidv4} from 'uuid';
import 'react-native-get-random-values';

import type {
  DocumentRepository,
  StoredDocument,
} from '../../repositories/DocumentRepository';
import type {Spec as VectorIndex} from '../../specs/NativeVectorIndex';
import {
  chunkPage,
  DEFAULT_CHUNK_OVERLAP_TOKENS,
  DEFAULT_CHUNK_TARGET_TOKENS,
  type ChunkOptions,
  type DocChunk,
  type DocPage,
} from './chunk';
import {
  EmbeddingMemoryError,
  type EmbeddedText,
  type EmbedderLoadOptions,
  type LocalEmbedder,
} from './embed';
import {retrieveChunks, type RetrievedChunk} from './retrieve';

const DOCUMENTS_FOLDER = 'documents';
/** Where `NativeVectorIndex` keeps its files. */
const VECTORS_FOLDER = 'rag';
/** The id at the start of the name of each file of a document. */
const FILE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?=\.|$)/;
/** The end of the name of a file that is still being copied. */
const PART = '.part';
/** The end of the name of the file next to a document that keeps its pages. */
export const SAVED_PAGES = '.pages';

/** The index files that `NativeVectorIndex` can't use: index the document again. */
const BROKEN_INDEX_CODES = [
  'E_VECTOR_MISSING',
  'E_VECTOR_CORRUPT',
  'E_VECTOR_DIMENSION',
];

/** A file as the document picker returns it. */
export interface PickedDocument {
  uri: string;
  name: string;
  mimeType: string;
}

export type SearchModel = EmbedderLoadOptions &
  Required<Pick<EmbedderLoadOptions, 'candidateId'>>;

/** Gets the finished part of a document, from 0 to 1. */
export type IndexProgress = (done: number) => void;

export interface DocumentMatches {
  chunks: RetrievedChunk[];
  /** The documents that could not be searched. */
  skipped: SkippedDocument[];
}

export interface SkippedDocument {
  id: string;
  /** Why it could not be prepared. Undefined when it was deleted. */
  error?: unknown;
}

export interface DocumentIndexerDeps {
  repository: DocumentRepository;
  vectorIndex: Pick<VectorIndex, 'deleteIndex' | 'search' | 'writeIndex'>;
  embedder: Pick<
    LocalEmbedder,
    | 'activeCandidate'
    | 'embedPassage'
    | 'embedQuery'
    | 'embedText'
    | 'load'
    | 'release'
    | 'residentBytes'
  >;
  /** Every page of a file in order. `notice` tells the user why there is no text. */
  readText(
    path: string,
    mimeType: string,
  ): Promise<{pages: DocPage[]; notice?: string}>;
  /** Ends `readText` early for a file that is deleted. */
  stopReading(path: string): void;
}

/** There is nothing to search in a document. The message is for the user. */
export class EmptyDocumentError extends Error {
  constructor(notice = '') {
    super(notice);
    this.name = 'EmptyDocumentError';
  }
}

/** The search model can't read a text of this length as a whole. */
export class TextTooLongError extends Error {
  constructor(readonly index: number) {
    super(`Text ${index} is too long for the search model`);
    this.name = 'TextTooLongError';
  }
}

export const documentPath = ({filePath}: Pick<StoredDocument, 'filePath'>) =>
  `${RNFS.DocumentDirectoryPath}/${filePath}`;

const isBrokenIndex = (error: unknown) =>
  BROKEN_INDEX_CODES.includes((error as {code?: string} | null)?.code ?? '');

const namesIn = async (folder: string): Promise<string[]> => {
  const path = `${RNFS.DocumentDirectoryPath}/${folder}`;
  // The folder comes with the first document.
  return (await RNFS.exists(path))
    ? (await RNFS.readDir(path)).map(({name}) => name)
    : [];
};

const removeFile = async (path: string) => {
  if (await RNFS.exists(path)) {
    await RNFS.unlink(path);
  }
};

const warnNotDeleted = (reason: unknown) =>
  console.warn('A file of a document was not deleted:', reason);

/** Vectors of another model give wrong matches without an error. */
const isReady = (document: StoredDocument | null, model: SearchModel) =>
  document?.status === 'ready' &&
  document.embeddingModelId === model.candidateId;

/** A page, or a part of it that starts at `charStart`. */
type PagePart = DocPage & {charStart: number};

const chunkPart = (
  docId: string,
  part: PagePart,
  options?: ChunkOptions,
): DocChunk[] =>
  chunkPage(docId, part, options).map(chunk => ({
    ...chunk,
    charStart: part.charStart + chunk.charStart,
    charEnd: part.charStart + chunk.charEnd,
  }));

/** Smaller parts of a chunk, mostly 2, with the usual overlap for their size. */
function splitChunk(chunk: DocChunk): DocChunk[] {
  const overlap = DEFAULT_CHUNK_OVERLAP_TOKENS / DEFAULT_CHUNK_TARGET_TOKENS;
  const targetTokens = Math.min(
    chunk.tokenCount - 1,
    Math.ceil(chunk.tokenCount / (2 - overlap)),
  );
  return chunkPart(chunk.docId, chunk, {
    targetTokens,
    overlapTokens: targetTokens * overlap,
  });
}

/**
 * Imports documents, prepares their text for the search and finds the parts
 * that answer a question. Everything stays on the phone.
 */
export class DocumentIndexer {
  /** 1 document at a time: the next one waits for this. */
  private lastIndex: Promise<unknown> = Promise.resolve();
  /** 1 call to the model at a time: the engine refuses a 2nd one. */
  private lastModelCall: Promise<unknown> = Promise.resolve();
  private modelUsers = 0;

  constructor(private readonly deps: DocumentIndexerDeps) {}

  /** The memory the search model takes now: 0 while it is not loaded. */
  get loadedModelBytes(): number {
    return this.deps.embedder.residentBytes;
  }

  /**
   * Copies a picked file into the app and indexes it. A document that can't be
   * indexed is not kept, and the error says why. Null when it was deleted
   * before it was ready. `onCreated` gets it as soon as it is in the list.
   */
  async importDocument(
    file: PickedDocument,
    model: SearchModel,
    onProgress?: IndexProgress,
    onCreated?: (document: StoredDocument) => void,
  ): Promise<StoredDocument | null> {
    const id = uuidv4();
    // The type of a file with an extension comes from that, and a content URI
    // has none.
    const [extension = ''] = /\.[a-z0-9]{1,10}$/i.exec(file.name) ?? [];
    // The row goes first: a copy that is cut short then belongs to a document
    // that can be deleted, and does not fill the phone unseen.
    const document = await this.deps.repository.createDocument({
      id,
      title: file.name.slice(0, file.name.length - extension.length),
      filename: file.name,
      mimeType: file.mimeType,
      filePath: `${DOCUMENTS_FOLDER}/${id}${extension.toLowerCase()}`,
    });
    const path = documentPath(document);
    let isKept = false;
    try {
      onCreated?.(document);
      await RNFS.mkdir(`${RNFS.DocumentDirectoryPath}/${DOCUMENTS_FOLDER}`);
      // It gets its name when it is complete, so nothing indexes half a file.
      await RNFS.copyFile(file.uri, `${path}${PART}`);
      await RNFS.moveFile(`${path}${PART}`, path);
      isKept = await this.indexDocument(id, model, onProgress);
    } catch (error) {
      // The copy is complete: with more free memory it can still be prepared.
      isKept =
        error instanceof EmbeddingMemoryError &&
        !!(await this.deps.repository.getDocument(id));
      // Without a row the user deleted it in the meantime: no error then.
      if (isKept || (await this.deps.repository.deleteDocument(id))) {
        throw error;
      }
    } finally {
      if (!isKept) {
        await this.deleteFiles(document);
      }
    }
    return this.deps.repository.getDocument(id);
  }

  /**
   * Prepares the text of an imported document for the search with this model,
   * if that is still to do. False when the document was deleted, or when
   * `signal` stopped it: then it still says `indexing`, like one cut short.
   */
  indexDocument(
    id: string,
    model: SearchModel,
    onProgress?: IndexProgress,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const turn = this.lastIndex.then(
      async () =>
        !signal?.aborted &&
        // A job before this one can have done it.
        (isReady(await this.deps.repository.getDocument(id), model) ||
          this.withModel(model, () =>
            this.buildIndex(id, model, onProgress, signal),
          )),
    );
    this.lastIndex = turn.catch(() => {});
    return turn;
  }

  /** Deletes a document with everything that was made from it. */
  async deleteDocument(id: string): Promise<void> {
    // The rows go first: a document without its files would look ready, files
    // without a document are never read. A running index sees that it is gone.
    const document = await this.deps.repository.deleteDocument(id);
    if (document) {
      this.deps.stopReading(documentPath(document));
      await this.deleteFiles(document);
    }
  }

  /**
   * Deletes the files of documents that are gone: the app was closed before
   * `deleteDocument` came to them, or they could not be deleted then.
   */
  async deleteLeftovers(): Promise<void> {
    const [files, vectorFiles] = await Promise.all([
      namesIn(DOCUMENTS_FOLDER),
      namesIn(VECTORS_FOLDER),
    ]);
    // The rows are read last: an import makes its row before its files, so
    // each file found above that is still in use has a row by now.
    const documents = await this.deps.repository.getDocuments();
    const kept = new Set(documents.map(({id}) => id));
    const leftoverId = (name: string) => {
      const id = FILE_ID.exec(name)?.[0];
      return id && !kept.has(id) ? id : undefined;
    };
    // Sorted, a document comes before its pages, see `deleteFiles`.
    for (const name of files.filter(leftoverId).sort()) {
      await removeFile(
        `${RNFS.DocumentDirectoryPath}/${DOCUMENTS_FOLDER}/${name}`,
      ).catch(warnNotDeleted);
    }
    for (const id of new Set(vectorFiles.map(leftoverId))) {
      if (id) {
        await this.deps.vectorIndex.deleteIndex(id).catch(warnNotDeleted);
      }
    }
  }

  /**
   * The parts of these documents that answer a question, best first. Finds
   * nothing once `signal` stops it.
   */
  findChunks(
    question: string,
    docIds: readonly string[],
    model: SearchModel,
    onProgress?: IndexProgress,
    signal?: AbortSignal,
  ): Promise<DocumentMatches> {
    // Someone waits for the answer, next to a loaded chat model: tight will do.
    const tight = {...model, allowTight: true};
    return this.withModel(tight, async () => {
      const {repository, vectorIndex, embedder} = this.deps;
      const usable = new Set<string>();
      const errors = new Map<string, unknown>();
      const prepare = async (id: string) => {
        const document = await repository.getDocument(id);
        const ready =
          document &&
          (isReady(document, model) ||
            (await this.indexDocument(id, tight, onProgress, signal).catch(
              error => {
                console.warn(`Document ${id} can't be searched:`, error);
                errors.set(id, error);
                return false;
              },
            )));
        return ready ? usable.add(id) : usable.delete(id);
      };
      for (const id of docIds) {
        if (!signal?.aborted) {
          await prepare(id);
        }
      }
      if (signal?.aborted) {
        return {chunks: [], skipped: []};
      }

      let queryVector: number[] = [];
      const search = () =>
        retrieveChunks(question, [...usable], {
          embedQuery: async text => {
            queryVector = Array.from(
              await this.callModel(model, () => embedder.embedQuery(text)),
            );
            return queryVector;
          },
          search: (ids, vector, topK) =>
            signal?.aborted
              ? Promise.resolve([])
              : vectorIndex.search(ids, vector, topK),
          readChunks: keys =>
            signal?.aborted ? Promise.resolve([]) : repository.readChunks(keys),
        });

      const chunks = await search().catch(async error => {
        if (!isBrokenIndex(error)) {
          throw error;
        }
        // The error does not say which document it is about, so ask for each.
        for (const id of [...usable]) {
          if (signal?.aborted) {
            return [];
          }
          await vectorIndex.search([id], queryVector, 1).catch(async reason => {
            if (!isBrokenIndex(reason)) {
              throw reason;
            }
            if (signal?.aborted) {
              return;
            }
            // Not `failed`: the question can be stopped before its turn.
            await repository.setStatus(id, 'indexing');
            await prepare(id);
          });
        }
        if (signal?.aborted) {
          return [];
        }
        return search();
      });
      if (signal?.aborted) {
        return {chunks: [], skipped: []};
      }
      return {
        chunks,
        skipped: docIds
          .filter(id => !usable.has(id))
          .map(id => ({id, error: errors.get(id)})),
      };
    });
  }

  /**
   * The vectors of texts that belong to no document, in the same order. Null
   * once `signal` stops it.
   */
  embedTexts(
    texts: readonly string[],
    model: SearchModel,
    signal?: AbortSignal,
  ): Promise<EmbeddedText[] | null> {
    // Someone waits for the answer, as in `findChunks`.
    return this.withModel({...model, allowTight: true}, async () => {
      const embedded: EmbeddedText[] = [];
      for (const [index, text] of texts.entries()) {
        if (signal?.aborted) {
          return null;
        }
        const result = await this.callModel(model, () =>
          this.deps.embedder.embedText(text),
        );
        if (!result) {
          throw new TextTooLongError(index);
        }
        embedded.push(result);
      }
      return signal?.aborted ? null : embedded;
    });
  }

  private async deleteFiles(document: StoredDocument): Promise<void> {
    const path = documentPath(document);
    const results = await Promise.allSettled([
      this.deps.vectorIndex.deleteIndex(document.id),
      removeFile(`${path}${PART}`),
      // The pages go last: without the document nothing saves them again.
      removeFile(path).finally(() => removeFile(`${path}${SAVED_PAGES}`)),
    ]);
    for (const result of results) {
      if (result.status === 'rejected') {
        warnNotDeleted(result.reason);
      }
    }
  }

  private async buildIndex(
    id: string,
    model: SearchModel,
    onProgress?: IndexProgress,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const {repository, vectorIndex, embedder} = this.deps;
    const document = await repository.getDocument(id);
    // Until the end this status keeps a new vector file from being read with
    // the old chunks, also when the app is closed in between.
    if (
      signal?.aborted ||
      !document ||
      !(await repository.setStatus(id, 'indexing'))
    ) {
      return false;
    }
    try {
      const {parts, pageCount, notice} = await this.readParts(document);
      if (signal?.aborted || !(await repository.getDocument(id))) {
        return false;
      }
      const total = parts.reduce((sum, {text}) => sum + text.length, 0);
      const chunks: DocChunk[] = [];
      const vectors: number[] = [];
      let before = 0;
      for (const part of parts) {
        const waiting = chunkPart(id, part);
        for (let next = waiting.shift(); next; next = waiting.shift()) {
          if (signal?.aborted) {
            return false;
          }
          const chunk = next;
          const vector = await this.callModel(model, () =>
            embedder.embedPassage(chunk.text),
          );
          if (signal?.aborted || !(await repository.getDocument(id))) {
            return false;
          }
          if (vector) {
            chunks.push(chunk);
            vectors.push(...vector);
            onProgress?.((before + chunk.charEnd - part.charStart) / total);
          } else if (chunk.tokenCount > 1) {
            // Too long for the model. A single token always fits: it has 8
            // characters at most.
            waiting.unshift(...splitChunk(chunk));
          }
        }
        before += part.text.length;
      }
      if (chunks.length === 0) {
        throw new EmptyDocumentError(notice);
      }
      await vectorIndex.writeIndex(id, vectors.length / chunks.length, vectors);
      const saved = await repository.saveIndex(id, {
        pageCount,
        embeddingModelId: model.candidateId,
        chunks,
      });
      if (!saved) {
        // Deleted while its vectors were written.
        await vectorIndex.deleteIndex(id);
      }
      return saved;
    } catch (error) {
      if (await repository.setStatus(id, 'failed')) {
        throw error;
      }
      // Deleted in the meantime, so its file was gone.
      return false;
    }
  }

  /**
   * The pages of a document. When its file is lost, the text that was saved
   * from them.
   */
  private async readParts(
    document: StoredDocument,
  ): Promise<{parts: PagePart[]; pageCount: number; notice?: string}> {
    const {repository, readText} = this.deps;
    const path = documentPath(document);
    try {
      const {pages, notice} = await readText(path, document.mimeType);
      return {
        parts: pages.map(page => ({...page, charStart: 0})),
        pageCount: pages.length,
        notice,
      };
    } catch (error) {
      const parts = await repository.readAllChunks(document.id);
      if (parts.length === 0 || (await RNFS.exists(path))) {
        throw error;
      }
      return {parts, pageCount: document.pageCount};
    }
  }

  /** Loads the model for its 1st user and frees its memory after the last one. */
  private async withModel<T>(
    model: SearchModel,
    work: () => Promise<T>,
  ): Promise<T> {
    const {embedder} = this.deps;
    await this.inTurn(async () => {
      await embedder.load(model);
      this.modelUsers += 1;
    });
    try {
      return await work();
    } finally {
      await this.inTurn(async () => {
        this.modelUsers -= 1;
        if (this.modelUsers === 0) {
          await embedder.release();
        }
      });
    }
  }

  private callModel<T>(model: SearchModel, call: () => Promise<T>): Promise<T> {
    return this.inTurn(() => {
      // Another model gives vectors of the same length but another meaning.
      if (this.deps.embedder.activeCandidate?.id !== model.candidateId) {
        throw new Error(`The search model ${model.candidateId} is not loaded`);
      }
      return call();
    });
  }

  private inTurn<T>(task: () => Promise<T>): Promise<T> {
    const turn = this.lastModelCall.then(task);
    this.lastModelCall = turn.catch(() => {});
    return turn;
  }
}
