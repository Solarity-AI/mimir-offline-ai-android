import {buildDocumentPrompt, citationsIn, withoutCitations} from '../cite';
import type {Citation} from '../cite';
import type {StoredChunk} from '../retrieve';

const chunks: StoredChunk[] = [
  {
    docId: 'pump',
    chunkIndex: 4,
    page: 3,
    charStart: 120,
    charEnd: 155,
    text: 'Change the oil every 500 hours [7].',
  },
  {
    docId: 'lamp',
    chunkIndex: 0,
    page: 1,
    charStart: 0,
    charEnd: 30,
    text: 'A red lamp means low pressure.',
  },
];
const titles: Record<string, string> = {pump: 'Pump manual', lamp: 'Lamps'};
const words = (text: string) => text.split(/\s+/).length;
const build = (overrides = {}) =>
  buildDocumentPrompt({
    question: 'When do I change the oil?',
    chunks,
    titleOf: id => titles[id],
    maxTokens: 1000,
    countTokens: words,
    ...overrides,
  });

describe('buildDocumentPrompt', () => {
  it('numbers the excerpts with their title and page and ends with the question', async () => {
    const prompt = await build();
    expect(prompt!.text).toContain(
      '[1] Pump manual, page 3\nChange the oil every 500 hours (7).\n\n' +
        '[2] Lamps, page 1\nA red lamp means low pressure.\n\n' +
        'Question: When do I change the oil?',
    );
    expect(prompt!.sources).toEqual([
      {
        index: 1,
        docId: 'pump',
        page: 3,
        charStart: 120,
        charEnd: 155,
        excerpt: 'Change the oil every 500 hours [7].',
      },
      {
        index: 2,
        docId: 'lamp',
        page: 1,
        charStart: 0,
        charEnd: 30,
        excerpt: 'A red lamp means low pressure.',
      },
    ]);
  });

  it('leaves out the lowest-ranked excerpts when the prompt is too long', async () => {
    const whole = words((await build())!.text);
    expect((await build({maxTokens: whole}))!.sources).toHaveLength(2);
    const shorter = await build({
      maxTokens: whole - 1,
      countTokens: async (text: string) => words(text),
    });
    expect(shorter!.sources.map(s => s.docId)).toEqual(['pump']);
    expect(shorter!.text).not.toContain('[2]');
  });

  it('gives no prompt without an excerpt or without room for 1', async () => {
    expect(await build({chunks: []})).toBeNull();
    expect(await build({maxTokens: 5})).toBeNull();
  });

  it('cuts a long excerpt after a word', async () => {
    const text = 'seven77 '.repeat(60).trim();
    const {sources} = (await build({chunks: [{...chunks[0], text}]}))!;
    expect(sources[0].excerpt.length).toBeLessThanOrEqual(242);
    expect(sources[0].excerpt).toMatch(/seven77 …$/);
  });
});

describe('citationsIn', () => {
  const sources: Citation[] = [1, 2, 3].map(index => ({
    index,
    docId: `doc${index}`,
    page: index * 10,
    charStart: index,
    charEnd: index + 5,
    excerpt: `text ${index}`,
  }));
  const cited = (answer: string) =>
    citationsIn(answer, sources).map(c => c.index);

  it('maps each marker to its place in a document', () => {
    expect(citationsIn('Every 500 hours [2].', sources)).toEqual([
      {
        index: 2,
        docId: 'doc2',
        page: 20,
        charStart: 2,
        charEnd: 7,
        excerpt: 'text 2',
      },
    ]);
  });

  it('gives each source 1 time, in the order of the answer', () => {
    expect(cited('A [3]. B [1][3]. C [1].')).toEqual([3, 1]);
  });

  it('reads 2 numbers in 1 marker', () => {
    expect(cited('A [1, 3] and B [2,1].')).toEqual([1, 3, 2]);
  });

  it('reads a range of numbers', () => {
    expect(cited('A [1-3].')).toEqual([1, 2, 3]);
    expect(cited('A [2 – 3] and B [1].')).toEqual([2, 3, 1]);
    expect(cited('A [3, 1-2].')).toEqual([3, 1, 2]);
  });

  it('takes from a range only the numbers with a source', () => {
    expect(cited('A [2-999999999999].')).toEqual([2, 3]);
    expect(cited('A [7-9], B [2026-12-23].')).toEqual([]);
  });

  it('ignores a number without a source', () => {
    expect(cited('A [99], B [0], C [-1], D [x], E [].')).toEqual([]);
    expect(cited('A [2, 99].')).toEqual([2]);
    expect(citationsIn('A [1].', [])).toEqual([]);
  });

  it.each([
    'Use ``list[1]``.',
    'Use ``a ` before list[1]``.',
    'Use ``a ` after list[1] and another ``` here``.',
    'Use ``list[1]\nand list[2]``.',
    'Use ``list[1]\r\nand list[2]``.',
    '```list[1]```',
    '~~~js\nlist[1]\n~~~',
    '  ~~~~js\r\nlist[1]\r\n  ~~~~~  ',
    '````md\n```js\nlist[1]\n```\n````',
    '~~~\n```\nlist[1]\n```\n~~~',
    '```js\nconst s = "```";\nlist[1]\n```',
    '~~~~\n~~~\nlist[1]\n~~~~',
    '~~~\n~~~ with text\nlist[1]\n~~~',
  ])('keeps code intact between real citations in %j', example => {
    const text = 'First [3].\n' + example + '\nLast [2].';
    expect(cited(text)).toEqual([3, 2]);
    expect(withoutCitations(text)).toBe('First.\n' + example + '\nLast.');
  });

  it.each(['~~~ts\nlist[1]', '````\n```\nlist[1]'])(
    'preserves the unfinished block while the answer streams: %j',
    code => {
      const text = 'First [3].\n' + code;
      expect(cited(text)).toEqual([3]);
      expect(withoutCitations(text)).toBe('First.\n' + code);
    },
  );

  it('does not let unmatched ticks or ordinary tildes hide a later source', () => {
    const sample = 'An unmatched ``, then `list[1]` and ~~~ text.';
    const text = sample + ' Read [2-3] and [1](https://example.org).';
    expect(cited(text)).toEqual([2, 3]);
    expect(withoutCitations(text)).toBe(
      sample + ' Read and [1](https://example.org).',
    );
  });

  it('never joins unmatched ticks across paragraphs', () => {
    const text = 'Use ` here [1].\r\n \r\nOr ` there [2].';
    expect(cited(text)).toEqual([1, 2]);
    expect(withoutCitations(text)).toBe('Use ` here.\r\n \r\nOr ` there.');
  });

  it('keeps independent code spans apart from a source between them', () => {
    const text = '``list[1]`` [3] and ``list[2]`` [2].';
    expect(cited(text)).toEqual([3, 2]);
    expect(withoutCitations(text)).toBe('``list[1]`` and ``list[2]``.');
  });

  it('ignores links and code', () => {
    expect(cited('See [1](https://example.com) and `list[2]`.')).toEqual([]);
    expect(cited('```\nlist[2]\n```\nThen [3].')).toEqual([3]);
    // The answer still runs: the code block is not closed yet.
    expect(cited('[1]\n```\nlist[2]')).toEqual([1]);
  });
});

describe('withoutCitations', () => {
  it('takes out the markers with the blank before them', () => {
    expect(withoutCitations('Every 500 hours [2]. Use oil [1, 3][4].')).toBe(
      'Every 500 hours. Use oil.',
    );
  });

  it('takes out a range, but not a date', () => {
    expect(withoutCitations('Use oil [1-3], no water [1, 2–3].')).toBe(
      'Use oil, no water.',
    );
    expect(withoutCitations('Signed [2026-12-23].')).toBe(
      'Signed [2026-12-23].',
    );
  });

  it('leaves links, code and other brackets as they are', () => {
    const text =
      'See [1](https://example.com), `list[2]`, [x]\n```\na [3]\n```';
    expect(withoutCitations(text)).toBe(text);
  });
});
