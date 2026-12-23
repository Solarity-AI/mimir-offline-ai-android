import {DEFAULT_TOP_K} from './retrieve';

/** The gate measures the same number of chunks an answer is based on. */
export const RECALL_K = DEFAULT_TOP_K;
export const MIN_RECALL_AT_6 = 0.8;
const MIN_QUESTIONS = 30;

export interface EvalQuestion {
  id: string;
  /** File name of the document with the answer. */
  doc: string;
  question: string;
  /** 1-based pages with the answer. Any 1 of them counts as a hit. */
  expectedPages: number[];
  /** Words of the answer that stand on every expected page. */
  expectedSnippets?: string[];
}

export interface EvalDataset {
  questions: EvalQuestion[];
}

/** A result of the search. `docId` is the file name used in `EvalQuestion.doc`. */
export interface EvalResult {
  docId: string;
  page: number;
}

/** Searches all documents of the set, best result first. */
export type EvalRetriever = (
  question: string,
) => Promise<ReadonlyArray<EvalResult>>;

export interface RecallMiss {
  id: string;
  doc: string;
  expectedPages: number[];
  /** What the search returned instead, best first. */
  found: EvalResult[];
}

export interface RecallScore {
  total: number;
  hits: number;
  recall: number;
}

export interface RecallReport extends RecallScore {
  k: number;
  threshold: number;
  passed: boolean;
  byDoc: Record<string, RecallScore>;
  misses: RecallMiss[];
}

const isText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Checks a parsed `qa.json` against the documents it asks about and throws 1
 * error that names every problem.
 */
export function validateEvalDataset(
  dataset: unknown,
  /** Number of pages per file name. */
  availableDocs: Readonly<Record<string, number>>,
): EvalDataset {
  const questions = isRecord(dataset) ? dataset.questions : undefined;
  if (!Array.isArray(questions)) {
    throw new Error('Invalid eval set: "questions" is not a list');
  }
  const problems: string[] = [];
  if (questions.length < MIN_QUESTIONS) {
    problems.push(
      `${questions.length} questions, at least ${MIN_QUESTIONS} needed`,
    );
  }
  const pagesOf = new Map(Object.entries(availableDocs));
  const ids = new Set<string>();
  questions.forEach((entry: unknown, i) => {
    const q = isRecord(entry) ? entry : {};
    const name = isText(q.id) ? q.id : `question ${i + 1}`;
    if (!isText(q.id)) {
      problems.push(`${name}: no id`);
    } else if (ids.has(q.id)) {
      problems.push(`${name}: id used twice`);
    } else {
      ids.add(q.id);
    }
    if (!isText(q.question)) {
      problems.push(`${name}: no question`);
    }
    const pageCount = isText(q.doc) ? pagesOf.get(q.doc) : undefined;
    if (pageCount === undefined) {
      problems.push(`${name}: unknown document`);
    }
    const pages = q.expectedPages;
    if (!Array.isArray(pages) || pages.length === 0) {
      problems.push(`${name}: no expected pages`);
    } else if (
      !pages.every(
        page =>
          Number.isInteger(page) && page >= 1 && page <= (pageCount ?? page),
      )
    ) {
      problems.push(`${name}: expected page outside the document`);
    }
    const snippets = q.expectedSnippets;
    if (
      snippets !== undefined &&
      !(Array.isArray(snippets) && snippets.every(isText))
    ) {
      problems.push(`${name}: expectedSnippets is not a list of texts`);
    }
  });
  if (problems.length > 0) {
    throw new Error(`Invalid eval set: ${problems.join('; ')}`);
  }
  return {questions: questions as EvalQuestion[]};
}

const score = (hits: number, total: number): RecallScore => ({
  total,
  hits,
  recall: total === 0 ? 0 : hits / total,
});

/**
 * Share of the questions for which 1 of the first `k` results is an expected
 * page of the right document. An error of the retriever reaches the caller, so
 * a broken search is not reported as a low score.
 */
export async function evaluateRecallAtK(
  questions: readonly EvalQuestion[],
  retriever: EvalRetriever,
  k: number = RECALL_K,
): Promise<RecallReport> {
  const misses: RecallMiss[] = [];
  const counts = new Map<string, {hits: number; total: number}>();
  // 1 after another: the device has 1 embedding model.
  for (const {id, doc, question, expectedPages} of questions) {
    const found = (await retriever(question)).slice(0, k);
    const hit = found.some(
      result => result.docId === doc && expectedPages.includes(result.page),
    );
    const count = counts.get(doc) ?? {hits: 0, total: 0};
    count.total += 1;
    if (hit) {
      count.hits += 1;
    } else {
      misses.push({
        id,
        doc,
        expectedPages,
        found: found.map(({docId, page}) => ({docId, page})),
      });
    }
    counts.set(doc, count);
  }
  const overall = score(questions.length - misses.length, questions.length);
  return {
    ...overall,
    k,
    threshold: MIN_RECALL_AT_6,
    passed: overall.recall >= MIN_RECALL_AT_6,
    byDoc: Object.fromEntries(
      [...counts].map(([doc, {hits, total}]) => [doc, score(hits, total)]),
    ),
    misses,
  };
}
