import {
  DEFAULT_CHUNK_OVERLAP_TOKENS,
  DEFAULT_CHUNK_TARGET_TOKENS,
  chunkDocumentPages,
  chunkPage,
  estimateTokenCount,
  tokenizeWithSpans,
} from '../chunk';

const makeWords = (count: number, prefix = 'word'): string =>
  Array.from({length: count}, (_, i) => `${prefix}${i}`).join(' ');

describe('page-aware document chunker (#29)', () => {
  it('returns no chunks for empty or whitespace-only pages', () => {
    expect(chunkPage('doc-1', {page: 1, text: ''})).toEqual([]);
    expect(chunkPage('doc-1', {page: 1, text: '   \n\t  '})).toEqual([]);
    expect(
      chunkDocumentPages('doc-1', [
        {page: 1, text: ''},
        {page: 2, text: '   '},
      ]),
    ).toEqual([]);
  });

  it('preserves exact charStart and charEnd spans into page text', () => {
    const pageText =
      '   Introduction paragraph with leading spaces.\n\nSecond paragraph with more words.   ';
    const chunks = chunkPage('doc-1', {page: 3, text: pageText});

    expect(chunks).toHaveLength(1);
    const [chunk] = chunks;
    expect(chunk.id).toBe('doc-1:p3:0');
    expect(chunk.docId).toBe('doc-1');
    expect(chunk.page).toBe(3);
    expect(chunk.text).toBe(pageText.slice(chunk.charStart, chunk.charEnd));
    expect(chunk.charStart).toBe(3);
    expect(chunk.charEnd).toBe(pageText.trimEnd().length);
    expect(chunk.tokenCount).toBe(estimateTokenCount(chunk.text));
  });

  it('splits long pages around 400 tokens with 60-token overlap by default', () => {
    const pageText = makeWords(900);
    const chunks = chunkPage('doc-2', {page: 1, text: pageText});

    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(chunks[0].tokenCount).toBe(DEFAULT_CHUNK_TARGET_TOKENS);

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      expect(chunk.page).toBe(1);
      expect(chunk.text).toBe(pageText.slice(chunk.charStart, chunk.charEnd));
      expect(chunk.tokenCount).toBeLessThanOrEqual(DEFAULT_CHUNK_TARGET_TOKENS);
      if (i > 0) {
        const prev = chunks[i - 1];
        expect(chunk.charStart).toBeLessThan(prev.charEnd);
        expect(chunk.charStart).toBeGreaterThan(prev.charStart);
        const overlapText = pageText.slice(chunk.charStart, prev.charEnd);
        expect(estimateTokenCount(overlapText)).toBe(
          DEFAULT_CHUNK_OVERLAP_TOKENS,
        );
      }
    }
  });

  it('never creates a chunk that crosses page boundaries', () => {
    const pages = [
      {page: 1, text: makeWords(50, 'alpha')},
      {page: 2, text: '   '},
      {page: 3, text: makeWords(50, 'beta')},
      {page: 4, text: makeWords(50, 'gamma')},
    ];
    const chunks = chunkDocumentPages('doc-3', pages, {
      targetTokens: 400,
      overlapTokens: 60,
    });

    expect(chunks).toHaveLength(3);
    expect(chunks.map(c => c.page)).toEqual([1, 3, 4]);
    expect(chunks[0].text).not.toContain('beta0');
    expect(chunks[1].text).not.toContain('alpha0');
    expect(chunks[1].text).not.toContain('gamma0');
    expect(chunks[2].text).not.toContain('beta0');
  });

  it('prefers paragraph or sentence edges near the target size', () => {
    const firstPart = `${makeWords(90, 'p1')}.`;
    const secondPart = `${makeWords(50, 'p2')}.`;
    const pageText = `${firstPart}\n\n${secondPart}`;

    const chunks = chunkPage(
      'doc-4',
      {page: 1, text: pageText},
      {targetTokens: 100, overlapTokens: 10},
    );

    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks[0].text).toBe(firstPart);
    expect(pageText.slice(chunks[0].charStart, chunks[0].charEnd)).toBe(
      chunks[0].text,
    );
    expect(pageText.slice(chunks[1].charStart, chunks[1].charEnd)).toBe(
      chunks[1].text,
    );
  });

  it('takes the point of a number for no sentence end', () => {
    const text = 'a b c d e f g 10.8 volts is the lowest voltage';
    const chunks = chunkPage(
      'doc-7',
      {page: 1, text},
      {targetTokens: 10, overlapTokens: 2},
    );

    expect(chunks.map(c => c.text)).toEqual([
      'a b c d e f g 10.8',
      '10.8 volts is the lowest voltage',
    ]);
  });

  it.each([
    '10.8',
    '1.250',
    '1,250.75',
    '23.12.2026',
    '2026-12-23',
    '15:38',
    '-10.8',
    '\u221210',
    '5–10',
    '4006381333931',
  ])('keeps %s whole at both edges of a chunk', number => {
    // The edges fall on each token of the number in turn.
    for (let before = 20; before < 45; before++) {
      const text = `${makeWords(before, 'a')} ${number} ${makeWords(40, 'b')}`;
      const chunks = chunkPage(
        'doc-8',
        {page: 1, text},
        {targetTokens: 40, overlapTokens: 6},
      );
      for (const chunk of chunks) {
        expect(chunk.text).toBe(text.slice(chunk.charStart, chunk.charEnd));
        expect(chunk.tokenCount).toBeLessThanOrEqual(40);
        for (const word of chunk.text.split(' ')) {
          expect(text.split(' ')).toContain(word);
        }
      }
    }
  });

  it.each(['10.8,', '1234567890', '電圧は10.8'])(
    'cuts a long text of %s without a space and loses nothing',
    piece => {
      const text = piece.repeat(100);
      for (let targetTokens = 1; targetTokens < 50; targetTokens++) {
        const chunks = chunkPage(
          'doc-9',
          {page: 1, text},
          {targetTokens, overlapTokens: targetTokens * 0.15},
        );
        expect(chunks[0].charStart).toBe(0);
        expect(chunks[chunks.length - 1].charEnd).toBe(text.length);
        chunks.forEach((chunk, i) => {
          expect(chunk.tokenCount).toBeLessThanOrEqual(targetTokens);
          if (i > 0) {
            expect(chunk.charStart).toBeGreaterThan(chunks[i - 1].charStart);
            expect(chunk.charStart).toBeLessThanOrEqual(chunks[i - 1].charEnd);
          }
        });
      }
    },
  );

  it('always makes forward progress even when overlapTokens >= targetTokens', () => {
    const pageText = makeWords(25);
    const chunks = chunkPage(
      'doc-5',
      {page: 2, text: pageText},
      {targetTokens: 10, overlapTokens: 99},
    );

    expect(chunks.length).toBeGreaterThan(1);
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i].charStart).toBeGreaterThan(chunks[i - 1].charStart);
    }
    expect(chunks[chunks.length - 1].charEnd).toBe(pageText.length);
  });

  it('falls back to defaults when targetTokens or overlapTokens is non-finite', () => {
    const page = {page: 1, text: 'alpha beta gamma'};

    const nanTarget = chunkPage('doc-6', page, {targetTokens: NaN});
    expect(nanTarget).toHaveLength(1);
    expect(nanTarget[0].text).toBe('alpha beta gamma');

    const infTarget = chunkPage('doc-6', page, {targetTokens: Infinity});
    expect(infTarget).toHaveLength(1);
    expect(infTarget[0].text).toBe('alpha beta gamma');

    const nanOverlap = chunkPage('doc-6', page, {
      targetTokens: 2,
      overlapTokens: NaN,
    });
    expect(nanOverlap.map(c => c.text)).toEqual(['alpha beta', 'beta gamma']);
  });

  it('does not split UTF-16 surrogate pairs inside long astral-plane tokens', () => {
    // 1 BMP letter + 5 astral math letters = 11 UTF-16 code units; offset 8 lands mid-surrogate.
    const text = 'a\u{1D400}\u{1D400}\u{1D400}\u{1D400}\u{1D400}';
    const spans = tokenizeWithSpans(text);

    expect(spans.length).toBeGreaterThan(1);
    const slices = spans.map(s => text.slice(s.start, s.end));
    expect(slices.join('')).toBe(text);
    for (const slice of slices) {
      // Every high surrogate must be paired with a low surrogate, and vice versa.
      for (let i = 0; i < slice.length; i++) {
        const code = slice.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
          const next = slice.charCodeAt(i + 1);
          expect(next >= 0xdc00 && next <= 0xdfff).toBe(true);
          i += 1;
        } else {
          expect(code >= 0xdc00 && code <= 0xdfff).toBe(false);
        }
      }
    }
  });
});
