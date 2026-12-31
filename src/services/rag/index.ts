import {documentRepository} from '../../repositories/DocumentRepository';
import NativeVectorIndex from '../../specs/NativeVectorIndex';
import {readDocumentText, stopReadingDocument} from './documentText';
import {LocalEmbedder} from './embed';
import {DocumentIndexer} from './indexer';

/** The only one in the app: it takes care that 1 search model is loaded. */
export const documentIndexer = new DocumentIndexer({
  repository: documentRepository,
  vectorIndex: NativeVectorIndex,
  embedder: new LocalEmbedder(),
  readText: readDocumentText,
  stopReading: stopReadingDocument,
});

export {EmbeddingMemoryError, type EmbeddedText} from './embed';
export {EmptyDocumentError, TextTooLongError, documentPath} from './indexer';
export type {
  DocumentIndexer,
  DocumentMatches,
  IndexProgress,
  PickedDocument,
  SearchModel,
  SkippedDocument,
} from './indexer';
export {buildDocumentPrompt, citationsIn} from './cite';
export type {Citation, DocumentPrompt, DocumentPromptInput} from './cite';
export {DEFAULT_TOP_K, rerankForDiversity, retrieveChunks} from './retrieve';
export type {
  ChunkKey,
  RetrieveDeps,
  RetrievedChunk,
  RetrieveOptions,
  StoredChunk,
} from './retrieve';
export {
  DEFAULT_CHUNK_OVERLAP_TOKENS,
  DEFAULT_CHUNK_TARGET_TOKENS,
  chunkDocumentPages,
  chunkPage,
  estimateTokenCount,
  tokenizeWithSpans,
} from './chunk';
export type {ChunkOptions, DocChunk, DocPage} from './chunk';
export {DocumentTextError, readDocumentText} from './documentText';
export type {DocumentText, DocumentTextReason} from './documentText';
