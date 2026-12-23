import type {VectorMatch} from '../../specs/NativeVectorIndex';

/** Number of chunks an answer is based on. */
export const DEFAULT_TOP_K = 6;
/** Matches read per chunk that is kept, so there is something to choose from. */
const CANDIDATES_PER_RESULT = 4;
/** Weight of the match with the question against new content (0 to 1). */
const DEFAULT_LAMBDA = 0.7;

export interface ChunkKey {
  docId: string;
  /** `chunk_index`: the row of the chunk in the vector file of its document. */
  chunkIndex: number;
}

/** A chunk as the database has it. */
export interface StoredChunk extends ChunkKey {
  page: number;
  charStart: number;
  charEnd: number;
  text: string;
}

export interface RetrievedChunk extends StoredChunk {
  /** Cosine similarity with the question, from -1 to 1. */
  score: number;
}

export interface RetrieveDeps {
  /** The vector of a question, for example `LocalEmbedder.embedQuery`. */
  embedQuery(question: string): Promise<ArrayLike<number>>;
  /** `NativeVectorIndex.search`. Its error codes reach the caller. */
  search(
    docIds: ReadonlyArray<string>,
    queryVector: ReadonlyArray<number>,
    topK: number,
  ): Promise<VectorMatch[]>;
  /** The chunks with these keys, in any order. A deleted chunk is left out. */
  readChunks(keys: ReadonlyArray<ChunkKey>): Promise<StoredChunk[]>;
}

export interface RetrieveOptions {
  topK?: number;
  /** 1 ranks by the match with the question only. Defaults to 0.7. */
  lambda?: number;
}

const wordsOf = (text: string): Set<string> =>
  new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);

/** Share of the words that 2 texts have in common, from 0 to 1. */
function similarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) {
    return 0;
  }
  const [small, large] = a.size < b.size ? [a, b] : [b, a];
  let shared = 0;
  for (const word of small) {
    if (large.has(word)) {
      shared += 1;
    }
  }
  return shared / (a.size + b.size - shared);
}

/**
 * Maximal marginal relevance: picks the chunk that matches the question best
 * and repeats the least of what is already picked, 1 after another. The index
 * returns no vectors, so the words of the chunks say how alike 2 chunks are.
 *
 * The scores of a search model lie close together, for example from 0.80 to
 * 0.85. They are spread to 0 to 1 for the ranking only: a few shared everyday
 * words would otherwise weigh more than the match with the question.
 */
export function rerankForDiversity<T extends {text: string; score: number}>(
  candidates: readonly T[],
  topK: number = DEFAULT_TOP_K,
  lambda: number = DEFAULT_LAMBDA,
): T[] {
  const scores = candidates.map(chunk => chunk.score);
  const lowest = Math.min(...scores);
  // Equal scores have no range, and 0 / 0 would switch the ranking off.
  const range = Math.max(...scores) - lowest || 1;
  const left = candidates.map(chunk => ({
    chunk,
    /** Match with the question, from 0 (worst of these chunks) to 1 (best). */
    match: (chunk.score - lowest) / range,
    words: wordsOf(chunk.text),
    /** Similarity with the picked chunk that is most like this one. */
    repeats: 0,
  }));
  const picked: T[] = [];
  while (left.length > 0 && picked.length < topK) {
    let best = 0;
    let bestValue = -Infinity;
    left.forEach(({match, repeats}, i) => {
      const value = lambda * match - (1 - lambda) * repeats;
      if (value > bestValue) {
        best = i;
        bestValue = value;
      }
    });
    const [next] = left.splice(best, 1);
    picked.push(next.chunk);
    for (const other of left) {
      other.repeats = Math.max(
        other.repeats,
        similarity(next.words, other.words),
      );
    }
  }
  return picked;
}

const keyOf = (docId: string, chunkIndex: number) => `${docId}:${chunkIndex}`;

/** The chunks of these documents that answer the question, best first. */
export async function retrieveChunks(
  question: string,
  docIds: readonly string[],
  deps: RetrieveDeps,
  options: RetrieveOptions = {},
): Promise<RetrievedChunk[]> {
  const topK = options.topK ?? DEFAULT_TOP_K;
  if (docIds.length === 0 || topK < 1 || question.trim() === '') {
    return [];
  }
  // A typed array does not cross the bridge.
  const queryVector = Array.from(await deps.embedQuery(question));
  const matches = await deps.search(
    docIds,
    queryVector,
    topK * CANDIDATES_PER_RESULT,
  );
  if (matches.length === 0) {
    return [];
  }
  const rows = await deps.readChunks(
    matches.map(({docId, index}) => ({docId, chunkIndex: index})),
  );
  const byKey = new Map(
    rows.map(row => [keyOf(row.docId, row.chunkIndex), row]),
  );
  const candidates = matches.flatMap(({docId, index, score}) => {
    const row = byKey.get(keyOf(docId, index));
    return row ? [{...row, score}] : [];
  });
  return rerankForDiversity(candidates, topK, options.lambda);
}
