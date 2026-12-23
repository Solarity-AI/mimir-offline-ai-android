import {rerankForDiversity, retrieveChunks} from '../retrieve';
import type {ChunkKey, RetrieveDeps, StoredChunk} from '../retrieve';

const chunk = (
  docId: string,
  chunkIndex: number,
  text = `${docId} text ${chunkIndex}`,
): StoredChunk => ({
  docId,
  chunkIndex,
  page: chunkIndex + 1,
  charStart: 0,
  charEnd: text.length,
  text,
});

const setup = (
  rows: StoredChunk[],
  matches: {docId: string; index: number; score: number}[],
) => {
  const deps = {
    embedQuery: jest.fn(async () => new Float32Array([1, 0])),
    search: jest.fn(async () => matches),
    readChunks: jest.fn(async (keys: ReadonlyArray<ChunkKey>) =>
      // The database gives the rows in its own order.
      rows
        .filter(row =>
          keys.some(
            key => key.docId === row.docId && key.chunkIndex === row.chunkIndex,
          ),
        )
        .reverse(),
    ),
  };
  return deps satisfies RetrieveDeps;
};

describe('retrieveChunks', () => {
  it('returns the 6 best chunks of 24 matches, best first', async () => {
    const rows = Array.from({length: 24}, (_, i) =>
      chunk('a', i, `word${i} other${i}`),
    );
    const deps = setup(
      rows,
      rows.map((_, i) => ({docId: 'a', index: i, score: 0.9 - i / 100})),
    );
    const found = await retrieveChunks('What is it?', ['a'], deps);
    expect(found.map(c => c.chunkIndex)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(found[0]).toEqual({...rows[0], score: 0.9});
    expect(deps.search).toHaveBeenCalledWith(['a'], [1, 0], 24);
    // A typed array does not cross the bridge.
    expect(Array.isArray((deps.search.mock.calls as unknown[][])[0][1])).toBe(
      true,
    );
  });

  it('keeps the answer when it shares a few everyday words with the best match', async () => {
    const rows = [
      chunk('a', 0, 'The logger of the station sends the values by radio'),
      chunk('a', 1, 'The memory of the logger is full after 40 days'),
      ...Array.from({length: 6}, (_, i) =>
        chunk('a', i + 2, `word${i} other${i}`),
      ),
    ];
    // The scores of the search model lie this close together.
    const scores = [0.85, 0.845, 0.82, 0.816, 0.812, 0.808, 0.804, 0.8];
    const deps = setup(
      rows,
      scores.map((score, index) => ({docId: 'a', index, score})),
    );
    const found = await retrieveChunks('How many days fit?', ['a'], deps);
    expect(found.map(c => c.chunkIndex)).toEqual([0, 1, 2, 3, 4, 5]);
    // The ranking changes the order only: the score is still the cosine.
    expect(found.map(c => c.score)).toEqual(scores.slice(0, 6));
  });

  it('finds the text of a match by its document and its row', async () => {
    const deps = setup(
      [chunk('a', 1), chunk('b', 1), chunk('b', 0)],
      [
        {docId: 'b', index: 1, score: 0.8},
        {docId: 'a', index: 1, score: 0.7},
      ],
    );
    const found = await retrieveChunks('q', ['a', 'b'], deps);
    expect(found.map(c => c.text)).toEqual(['b text 1', 'a text 1']);
  });

  it('leaves out a match without a row, for example of a deleted document', async () => {
    const deps = setup(
      [chunk('a', 0)],
      [
        {docId: 'gone', index: 0, score: 0.9},
        {docId: 'a', index: 0, score: 0.5},
      ],
    );
    const found = await retrieveChunks('q', ['gone', 'a'], deps);
    expect(found.map(c => c.docId)).toEqual(['a']);
  });

  it('finds nothing in an empty index', async () => {
    const deps = setup([], []);
    expect(await retrieveChunks('q', ['a'], deps)).toEqual([]);
    expect(deps.readChunks).not.toHaveBeenCalled();
  });

  it('does not search without a question or a document', async () => {
    const deps = setup([], []);
    expect(await retrieveChunks('  ', ['a'], deps)).toEqual([]);
    expect(await retrieveChunks('q', [], deps)).toEqual([]);
    expect(deps.embedQuery).not.toHaveBeenCalled();
  });

  it('passes the error of the index on, so the document can be indexed again', async () => {
    const deps = setup([], []);
    const error = Object.assign(new Error('missing'), {
      code: 'E_VECTOR_MISSING',
    });
    deps.search.mockRejectedValueOnce(error);
    await expect(retrieveChunks('q', ['a'], deps)).rejects.toBe(error);
  });
});

describe('rerankForDiversity', () => {
  const same = 'the pump needs new oil every 500 hours of work';
  const candidates = [
    {id: 'best', text: same, score: 0.85},
    {id: 'copy', text: `${same} .`, score: 0.848},
    {
      id: 'other',
      text: 'call the service desk when the lamp is red',
      score: 0.835,
    },
    {id: 'last', text: 'our office is closed on sundays', score: 0.8},
  ];

  it('takes a chunk with new content before a copy of a better one', () => {
    const ids = rerankForDiversity(candidates, 3).map(c => c.id);
    expect(ids).toEqual(['best', 'other', 'copy']);
    expect(rerankForDiversity(candidates, 2).map(c => c.id)).toEqual([
      'best',
      'other',
    ]);
  });

  it('ranks by the score alone with lambda 1', () => {
    const ids = rerankForDiversity(candidates, 3, 1).map(c => c.id);
    expect(ids).toEqual(['best', 'copy', 'other']);
  });

  it('keeps a much better match, also when it repeats a part', () => {
    const ids = rerankForDiversity(
      [candidates[0], candidates[1], {...candidates[2], score: 0.3}],
      2,
    ).map(c => c.id);
    expect(ids).toEqual(['best', 'copy']);
  });

  it('keeps the order of equal scores and still puts a copy behind', () => {
    const ids = rerankForDiversity(
      [
        {id: 'first', text: same, score: 0.82},
        {id: 'copy', text: `${same} .`, score: 0.82},
        {id: 'second', text: 'call us when a lamp is red', score: 0.82},
        {id: 'third', text: 'doors close at noon', score: 0.82},
      ],
      4,
    ).map(c => c.id);
    expect(ids).toEqual(['first', 'second', 'third', 'copy']);
  });
});
