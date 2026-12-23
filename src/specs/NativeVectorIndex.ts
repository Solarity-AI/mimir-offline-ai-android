import type {TurboModule} from 'react-native';
import {Platform, TurboModuleRegistry} from 'react-native';

export interface VectorMatch {
  docId: string;
  /** Position of the vector in `vectorsFlat`, so `chunk_index` in `doc_chunks`. */
  index: number;
  /** Cosine similarity, from -1 to 1. */
  score: number;
}

/**
 * The vectors of each document in 1 file on the phone (`files/rag/<docId>.f32`).
 * A rejected call has 1 of these codes:
 * - `E_VECTOR_DOC_ID`: the id has other characters than A-Z, a-z, 0-9, `_` and `-`;
 * - `E_VECTOR_INPUT`: `dim`, `topK` or the number of values can't be right;
 * - `E_VECTOR_DIMENSION`: the query has another length than the vectors of a document;
 * - `E_VECTOR_MISSING`: a document has no index;
 * - `E_VECTOR_CORRUPT`: an index file is damaged, so the document must be indexed again;
 * - `E_VECTOR_IO`: the phone could not read or write a file, for example when it is full.
 */
export interface Spec extends TurboModule {
  /**
   * Saves the vectors of a document in 1 step and replaces its old index.
   * `vectorsFlat` has the vectors one after the other. It must be a plain
   * array: a typed array does not cross the bridge, so use `Array.from`.
   */
  writeIndex(
    docId: string,
    dim: number,
    vectorsFlat: ReadonlyArray<number>,
  ): Promise<void>;

  /**
   * The `topK` best matches over all these documents, best first. A vector of
   * only zeros or with a value that is not finite never matches.
   */
  search(
    docIds: ReadonlyArray<string>,
    queryVector: ReadonlyArray<number>,
    topK: number,
  ): Promise<VectorMatch[]>;

  /** Resolves with false when the document had no index. */
  deleteIndex(docId: string): Promise<boolean>;
}

// Only load the module on Android
export default Platform.OS === 'android'
  ? TurboModuleRegistry.getEnforcing<Spec>('VectorIndexModule')
  : (null as any as Spec);
