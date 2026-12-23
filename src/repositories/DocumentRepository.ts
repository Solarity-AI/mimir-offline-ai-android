import {Q} from '@nozbe/watermelondb';

import {getDocumentsDatabase} from '../database';
import type DocChunk from '../database/models/DocChunk';
import type Document from '../database/models/Document';
import type {ChunkKey, StoredChunk} from '../services/rag/retrieve';

/**
 * - `indexing`: its text is being prepared for the search. A document that says
 *   so when the app starts was cut short.
 * - `ready`: a question can find its text.
 * - `failed`: the last try stopped with an error, so it has to be indexed again.
 */
export type DocumentStatus = 'indexing' | 'ready' | 'failed';

export interface NewDocument {
  id: string;
  title: string;
  filename: string;
  mimeType: string;
  /** Below `DocumentDirectoryPath`: an app update can move that folder. */
  filePath: string;
}

export interface StoredDocument extends NewDocument {
  pageCount: number;
  chunkCount: number;
  /** The search model that made its vectors; null before the 1st index. */
  embeddingModelId: string | null;
  status: DocumentStatus;
  createdAt: number;
}

export interface DocumentIndex {
  pageCount: number;
  embeddingModelId: string;
  /** In the order of the vectors: the position is the `chunk_index`. */
  chunks: ReadonlyArray<
    Pick<StoredChunk, 'page' | 'charStart' | 'charEnd' | 'text'>
  >;
}

const toStored = (row: Document): StoredDocument => ({
  id: row.id,
  title: row.title,
  filename: row.filename,
  mimeType: row.mimeType,
  filePath: row.filePath,
  pageCount: row.pageCount,
  chunkCount: row.chunkCount,
  embeddingModelId: row.embeddingModelId ?? null,
  status: row.status as DocumentStatus,
  createdAt: row.createdAt,
});

const toStoredChunk = (row: DocChunk): StoredChunk => ({
  docId: row.documentId,
  chunkIndex: row.chunkIndex,
  page: row.page,
  charStart: row.charStart,
  charEnd: row.charEnd,
  text: row.text,
});

/** The imported documents and their text chunks. The vectors are in files. */
class DocumentRepository {
  /** Newest first. */
  async getDocuments(): Promise<StoredDocument[]> {
    const rows = await this.documents()
      .query(Q.sortBy('created_at', Q.desc))
      .fetch();
    return rows.map(toStored);
  }

  async getDocument(id: string): Promise<StoredDocument | null> {
    const row = await this.find(id);
    return row && toStored(row);
  }

  async createDocument(document: NewDocument): Promise<StoredDocument> {
    return this.database.write(async () =>
      toStored(
        await this.documents().create(row => {
          // The files of a document have its id in their names.
          row._raw.id = document.id;
          row.title = document.title;
          row.filename = document.filename;
          row.mimeType = document.mimeType;
          row.filePath = document.filePath;
          row.status = 'indexing';
        }),
      ),
    );
  }

  /** False when the document is gone. */
  async setStatus(id: string, status: DocumentStatus): Promise<boolean> {
    return this.database.write(async () => {
      const row = await this.find(id);
      await row?.update(document => {
        document.status = status;
      });
      return row !== null;
    });
  }

  /**
   * Replaces the chunks of a document and makes it ready, all or nothing. Save
   * its vectors first. False when the document was deleted in the meantime.
   * After an error set the status: until then this row says `ready` in memory.
   */
  async saveIndex(id: string, index: DocumentIndex): Promise<boolean> {
    return this.database.write(async () => {
      const row = await this.find(id);
      if (!row) {
        return false;
      }
      const old = await this.chunksOf(id);
      await this.database.batch([
        ...old.map(chunk => chunk.prepareDestroyPermanently()),
        ...index.chunks.map((chunk, position) =>
          this.chunks().prepareCreate(record => {
            record.documentId = id;
            record.chunkIndex = position;
            record.page = chunk.page;
            record.charStart = chunk.charStart;
            record.charEnd = chunk.charEnd;
            record.text = chunk.text;
          }),
        ),
        row.prepareUpdate(document => {
          document.pageCount = index.pageCount;
          document.chunkCount = index.chunks.length;
          document.embeddingModelId = index.embeddingModelId;
          document.status = 'ready';
        }),
      ]);
      return true;
    });
  }

  /** Deletes a document with its chunks. Returns what it was, if it was there. */
  async deleteDocument(id: string): Promise<StoredDocument | null> {
    return this.database.write(async () => {
      const row = await this.find(id);
      if (!row) {
        return null;
      }
      const deleted = toStored(row);
      const chunks = await this.chunksOf(id);
      await this.database.batch(
        [...chunks, row].map(record => record.prepareDestroyPermanently()),
      );
      return deleted;
    });
  }

  /** The chunks with these keys, in any order. */
  async readChunks(keys: ReadonlyArray<ChunkKey>): Promise<StoredChunk[]> {
    const wanted = new Map<string, number[]>();
    for (const {docId, chunkIndex} of keys) {
      wanted.set(docId, [...(wanted.get(docId) ?? []), chunkIndex]);
    }
    const rows = await Promise.all(
      [...wanted].map(([docId, positions]) =>
        this.chunks()
          .query(
            Q.where('document_id', docId),
            Q.where('chunk_index', Q.oneOf(positions)),
          )
          .fetch(),
      ),
    );
    return rows.flat().map(toStoredChunk);
  }

  /** All chunks of a document in their order. */
  async readAllChunks(id: string): Promise<StoredChunk[]> {
    const rows = await this.chunksOf(id);
    return rows.map(toStoredChunk).sort((a, b) => a.chunkIndex - b.chunkIndex);
  }

  private get database() {
    return getDocumentsDatabase();
  }

  private documents() {
    return this.database.collections.get<Document>('documents');
  }

  private chunks() {
    return this.database.collections.get<DocChunk>('doc_chunks');
  }

  private chunksOf(id: string) {
    return this.chunks().query(Q.where('document_id', id)).fetch();
  }

  // `find` of WatermelonDB rejects for a missing record.
  private async find(id: string): Promise<Document | null> {
    const [row] = await this.documents().query(Q.where('id', id)).fetch();
    return row ?? null;
  }
}

export const documentRepository = new DocumentRepository();
export type {DocumentRepository};
