import {readdirSync, readFileSync} from 'fs';
import {join} from 'path';

import {chunkDocumentPages} from '../chunk';
import type {DocPage} from '../chunk';
import {evaluateRecallAtK, validateEvalDataset} from '../evalRecall';
import type {EvalQuestion, EvalResult} from '../evalRecall';
import {retrieveChunks} from '../retrieve';
import type {StoredChunk} from '../retrieve';

const DIR = join(__dirname, '../../../../e2e/fixtures/rag');
const PDFS = readdirSync(DIR).filter(name => name.endsWith('.pdf'));

/** Reads the uncompressed text of the fixtures; not a general PDF reader. */
function pagesOf(name: string): DocPage[] {
  const pdf = readFileSync(join(DIR, name), 'latin1');
  return [...pdf.matchAll(/stream\r?\n([\s\S]*?)endstream/g)].map(
    ([, stream], i) => ({
      page: i + 1,
      text: [...stream.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)]
        .map(([, line]) => line.replace(/\\(.)/g, '$1'))
        .join('\n'),
    }),
  );
}

const docs = new Map(PDFS.map(name => [name, pagesOf(name)]));
const pageCounts = Object.fromEntries(
  [...docs].map(([name, pages]) => [name, pages.length]),
);
const qa = JSON.parse(readFileSync(join(DIR, 'qa.json'), 'utf8'));

const makeQuestions = (count: number): EvalQuestion[] =>
  Array.from({length: count}, (_, i) => ({
    id: `q${i}`,
    doc: 'a.pdf',
    question: `${i}`,
    expectedPages: [2],
  }));
const right: EvalResult = {docId: 'a.pdf', page: 2};
const wrongPage: EvalResult = {docId: 'a.pdf', page: 1};
const wrongDoc: EvalResult = {docId: 'b.pdf', page: 2};

describe('the eval set', () => {
  it('has 3 PDF files of at least 6 pages, each below 200 KiB', () => {
    expect(PDFS).toHaveLength(3);
    for (const name of PDFS) {
      const bytes = readFileSync(join(DIR, name));
      expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
      expect(bytes.length).toBeLessThan(200 * 1024);
      const pageObjects = bytes.toString('latin1').match(/\/Type \/Page\s/g);
      expect(pageObjects).toHaveLength(pageCounts[name]);
      expect(pageCounts[name]).toBeGreaterThanOrEqual(6);
    }
  });

  it('has 10 valid questions for each file', () => {
    const {questions} = validateEvalDataset(qa, pageCounts);
    expect(questions).toHaveLength(30);
    for (const name of PDFS) {
      expect(questions.filter(q => q.doc === name)).toHaveLength(10);
    }
  });

  it('has the answer on every expected page', () => {
    for (const q of validateEvalDataset(qa, pageCounts).questions) {
      for (const page of q.expectedPages) {
        const text = docs.get(q.doc)![page - 1].text.replace(/\s+/g, ' ');
        for (const snippet of q.expectedSnippets ?? []) {
          expect({id: q.id, page, found: text.includes(snippet)}).toEqual({
            id: q.id,
            page,
            found: true,
          });
        }
      }
    }
  });
});

describe('the scanned handbook', () => {
  it('has 3 pages that are only pictures, so its text comes from the text recognition', () => {
    const pdf = readFileSync(join(DIR, 'scans/handbook-scan.pdf'), 'latin1');
    expect(pdf.match(/\/Type \/Page\s/g)).toHaveLength(3);
    expect(pdf.match(/\/DCTDecode/g)).toHaveLength(3);
    expect(pdf).not.toContain('/Font');
    expect(pdf.length).toBeLessThan(200 * 1024);
  });
});

describe('validateEvalDataset', () => {
  const check = (questions: unknown) => () =>
    validateEvalDataset({questions}, {'a.pdf': 3});
  const withFirst = (change: Record<string, unknown>) => {
    const [first, ...rest] = makeQuestions(30);
    return check([{...first, ...change}, ...rest]);
  };

  it('accepts a valid set', () => {
    expect(check(makeQuestions(30))().questions).toHaveLength(30);
  });

  it.each([
    ['page 0', {expectedPages: [0]}, 'outside the document'],
    ['a page after the last', {expectedPages: [4]}, 'outside the document'],
    ['half a page', {expectedPages: [1.5]}, 'outside the document'],
    ['no pages', {expectedPages: []}, 'no expected pages'],
    ['a missing field', {question: undefined}, 'no question'],
    ['an id used twice', {id: 'q1'}, 'id used twice'],
    ['an unknown document', {doc: 'b.pdf'}, 'unknown document'],
    ['a name every object has', {doc: 'constructor'}, 'unknown document'],
    ['a snippet that is no list', {expectedSnippets: 'x'}, 'expectedSnippets'],
  ])('refuses %s', (_, change, message) => {
    expect(withFirst(change)).toThrow(message);
  });

  it('refuses fewer than 30 questions and a file without a list', () => {
    expect(check(makeQuestions(29))).toThrow('29 questions');
    expect(check(undefined)).toThrow('not a list');
    expect(() => validateEvalDataset(null, {})).toThrow('not a list');
  });

  it('names every problem at once', () => {
    expect(withFirst({id: '', doc: 'b.pdf'})).toThrow(
      'question 1: no id; question 1: unknown document',
    );
  });
});

describe('evaluateRecallAtK', () => {
  const run = (hits: number) =>
    evaluateRecallAtK(makeQuestions(30), async question =>
      Number(question) < hits ? [right] : [wrongPage],
    );

  it('passes with 24 of 30 and fails with 23 of 30', async () => {
    expect(await run(24)).toMatchObject({
      k: 6,
      threshold: 0.8,
      hits: 24,
      total: 30,
      recall: 0.8,
      passed: true,
    });
    expect(await run(23)).toMatchObject({hits: 23, passed: false});
  });

  it('counts the same page of another document as a miss and says so', async () => {
    const questions = makeQuestions(1);
    const report = await evaluateRecallAtK(questions, async () => [wrongDoc]);
    expect(report.hits).toBe(0);
    expect(report.misses).toEqual([
      {id: 'q0', doc: 'a.pdf', expectedPages: [2], found: [wrongDoc]},
    ]);
  });

  it('counts rank 6 and not rank 7', async () => {
    const at = async (rank: number) =>
      (
        await evaluateRecallAtK(makeQuestions(1), async () => [
          ...Array(rank - 1).fill(wrongPage),
          right,
        ])
      ).hits;
    expect(await at(6)).toBe(1);
    expect(await at(7)).toBe(0);
  });

  it('counts a question 1 time, also with 2 matching results', async () => {
    const report = await evaluateRecallAtK(makeQuestions(2), async question =>
      question === '0' ? [right, right] : [],
    );
    expect(report).toMatchObject({hits: 1, recall: 0.5});
  });

  it('gives the score of each document', async () => {
    const [a, b] = makeQuestions(2);
    const report = await evaluateRecallAtK(
      [a, {...b, doc: 'b.pdf'}],
      async () => [right],
    );
    expect(report.byDoc).toEqual({
      'a.pdf': {hits: 1, total: 1, recall: 1},
      'b.pdf': {hits: 0, total: 1, recall: 0},
    });
  });

  it('does not pass without questions', async () => {
    const report = await evaluateRecallAtK([], async () => []);
    expect(report).toMatchObject({recall: 0, passed: false});
  });

  it('passes the error of the search on', async () => {
    const failing = evaluateRecallAtK(makeQuestions(1), async () => {
      throw new Error('no index');
    });
    await expect(failing).rejects.toThrow('no index');
  });
});

describe('chunking and ranking on the eval set', () => {
  /** Word counts weighted by rarity stand in for the embedding model. */
  const wordsOf = (text: string): string[] =>
    text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

  const rows: StoredChunk[] = [...docs].flatMap(([name, pages]) =>
    chunkDocumentPages(name, pages).map((chunk, chunkIndex) => ({
      ...chunk,
      chunkIndex,
    })),
  );
  const vocabulary = [...new Set(rows.flatMap(row => wordsOf(row.text)))];
  const weights = vocabulary.map(word =>
    Math.log(
      rows.length / rows.filter(r => wordsOf(r.text).includes(word)).length,
    ),
  );
  const embed = (text: string) => {
    const words = wordsOf(text);
    const vector = vocabulary.map(
      (word, i) => words.filter(w => w === word).length * weights[i],
    );
    const norm = Math.hypot(...vector) || 1;
    return vector.map(value => value / norm);
  };
  const vectors = rows.map(row => embed(row.text));

  const retriever = (question: string) =>
    retrieveChunks(question, PDFS, {
      embedQuery: async text => embed(text),
      search: async (_, query, topK) =>
        rows
          .map((row, i) => ({
            docId: row.docId,
            index: row.chunkIndex,
            score: vectors[i].reduce((sum, v, j) => sum + v * query[j], 0),
          }))
          .sort((a, b) => b.score - a.score)
          .slice(0, topK),
      readChunks: async keys =>
        rows.filter(row =>
          keys.some(
            key => key.docId === row.docId && key.chunkIndex === row.chunkIndex,
          ),
        ),
    });

  it('finds the page of at least 80% of the questions by their words', async () => {
    const report = await evaluateRecallAtK(qa.questions, retriever);
    // A failure shows which questions missed.
    expect(report.passed ? [] : report.misses).toEqual([]);
  });
});
