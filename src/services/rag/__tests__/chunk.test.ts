import {
  DEFAULT_CHUNK_OVERLAP_TOKENS,
  DEFAULT_CHUNK_TARGET_TOKENS,
  chunkDocumentPages,
  chunkPage,
  estimateTokenCount,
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
});
