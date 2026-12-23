export interface DocPage {
  /** 1-based page number in the source document. */
  page: number;
  text: string;
}

export interface DocChunk {
  id: string;
  docId: string;
  page: number;
  charStart: number;
  charEnd: number;
  text: string;
  tokenCount: number;
}

export interface ChunkOptions {
  /** Target chunk size in approximate tokens. Defaults to 400. */
  targetTokens?: number;
  /** Token overlap carried from the end of one chunk to the next on the same page. Defaults to 60. */
  overlapTokens?: number;
}

export const DEFAULT_CHUNK_TARGET_TOKENS = 400;
export const DEFAULT_CHUNK_OVERLAP_TOKENS = 60;

interface TokenSpan {
  start: number;
  end: number;
}

const MAX_CHARS_PER_SUBTOKEN = 8;

/**
 * Splits text into approximate token spans whose `[start, end)` offsets map
 * directly into the original `text` string. Splits on words, punctuation, and
 * long unbroken runs so `text.slice(charStart, charEnd)` always matches `text`.
 */
export function tokenizeWithSpans(text: string): TokenSpan[] {
  const spans: TokenSpan[] = [];
  const pattern = /[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const start = match.index;
    const raw = match[0];
    if (raw.length <= MAX_CHARS_PER_SUBTOKEN) {
      spans.push({start, end: start + raw.length});
    } else {
      for (let offset = 0; offset < raw.length; ) {
        let subEnd = Math.min(offset + MAX_CHARS_PER_SUBTOKEN, raw.length);
        if (subEnd < raw.length) {
          const prev = raw.charCodeAt(subEnd - 1);
          const next = raw.charCodeAt(subEnd);
          if (
            prev >= 0xd800 &&
            prev <= 0xdbff &&
            next >= 0xdc00 &&
            next <= 0xdfff
          ) {
            subEnd = subEnd - 1 > offset ? subEnd - 1 : subEnd + 1;
          }
        }
        spans.push({start: start + offset, end: start + subEnd});
        offset = subEnd;
      }
    }
  }
  return spans;
}

export function estimateTokenCount(text: string): number {
  return tokenizeWithSpans(text).length;
}

// 1 sign can stand between 2 digits: 10.8, 23.12.2026, 15:38. A minus before the
// 1st digit belongs to the number too.
const NUMBER_BEFORE = /(?:\p{N}[.,:/]?|[\u2212–-])$/u;
const NUMBER_AFTER = /^[.,:/\u2212–-]?\p{N}/u;

/** Whether a cut before token `i` falls inside a number like 10.8 or 23.12.2026. */
function isInNumber(text: string, spans: TokenSpan[], i: number): boolean {
  const {start} = spans[i];
  return (
    NUMBER_BEFORE.test(text.slice(Math.max(0, start - 3), start)) &&
    NUMBER_AFTER.test(text.slice(start, start + 3))
  );
}

/**
 * The token closest to `idx` with no number cut before it: back to `minIdx`
 * first, then on to `maxIdx`. `idx` when all of them are inside a number.
 */
function keepNumberWhole(
  text: string,
  spans: TokenSpan[],
  idx: number,
  minIdx: number,
  maxIdx: number,
): number {
  for (let i = idx; i >= minIdx; i--) {
    if (!isInNumber(text, spans, i)) {
      return i;
    }
  }
  for (let i = idx + 1; i <= maxIdx; i++) {
    if (!isInNumber(text, spans, i)) {
      return i;
    }
  }
  return idx;
}

/**
 * Finds a natural boundary (blank line or sentence end) near `idealEndIdx`
 * within the final 20% of the chunk window so chunks break cleanly when
 * possible without exceeding `idealEndIdx`. Never cuts a number that fits
 * into these 20%.
 */
function pickChunkEndToken(
  text: string,
  spans: TokenSpan[],
  startIdx: number,
  idealEndIdx: number,
): number {
  if (idealEndIdx >= spans.length) {
    return spans.length;
  }
  const windowSize = idealEndIdx - startIdx;
  const minCandidate = startIdx + Math.max(1, Math.floor(windowSize * 0.8));

  for (let i = idealEndIdx - 1; i >= minCandidate; i--) {
    const gap = text.slice(spans[i].end, spans[i + 1].start);
    if (/\r?\n\s*\r?\n/.test(gap)) {
      return i + 1;
    }
  }
  for (let i = idealEndIdx - 1; i >= minCandidate; i--) {
    const tokenText = text.slice(spans[i].start, spans[i].end);
    if (
      (tokenText === '.' || tokenText === '!' || tokenText === '?') &&
      !isInNumber(text, spans, i + 1)
    ) {
      return i + 1;
    }
  }
  return keepNumberWhole(
    text,
    spans,
    idealEndIdx,
    minCandidate + 1,
    idealEndIdx,
  );
}

/**
 * Chunks a single document page into `DocChunk` records. Never crosses page
 * boundaries and preserves exact `[charStart, charEnd)` character offsets into
 * `page.text` so citations can highlight the exact source span.
 */
export function chunkPage(
  docId: string,
  page: DocPage,
  options: ChunkOptions = {},
): DocChunk[] {
  const rawTarget =
    typeof options.targetTokens === 'number' &&
    Number.isFinite(options.targetTokens)
      ? options.targetTokens
      : DEFAULT_CHUNK_TARGET_TOKENS;
  const targetTokens = Math.max(1, Math.floor(rawTarget));
  const rawOverlapInput =
    typeof options.overlapTokens === 'number' &&
    Number.isFinite(options.overlapTokens)
      ? options.overlapTokens
      : DEFAULT_CHUNK_OVERLAP_TOKENS;
  const rawOverlap = Math.max(0, Math.floor(rawOverlapInput));
  const overlapTokens = Math.min(rawOverlap, Math.max(0, targetTokens - 1));

  const spans = tokenizeWithSpans(page.text);
  if (spans.length === 0) {
    return [];
  }

  const chunks: DocChunk[] = [];
  let startIdx = 0;
  let chunkIndex = 0;

  while (startIdx < spans.length) {
    const idealEndIdx = Math.min(spans.length, startIdx + targetTokens);
    const endIdx = pickChunkEndToken(page.text, spans, startIdx, idealEndIdx);
    const charStart = spans[startIdx].start;
    const charEnd = spans[endIdx - 1].end;

    chunks.push({
      id: `${docId}:p${page.page}:${chunkIndex}`,
      docId,
      page: page.page,
      charStart,
      charEnd,
      text: page.text.slice(charStart, charEnd),
      tokenCount: endIdx - startIdx,
    });
    chunkIndex += 1;

    if (endIdx >= spans.length) {
      break;
    }

    const nextStart = Math.max(startIdx + 1, endIdx - overlapTokens);
    startIdx = keepNumberWhole(
      page.text,
      spans,
      nextStart,
      Math.max(startIdx + 1, nextStart - overlapTokens),
      endIdx,
    );
  }

  return chunks;
}

/**
 * Chunks an array of document pages independently so no chunk ever spans two
 * pages. Empty or whitespace-only pages produce no chunks.
 */
export function chunkDocumentPages(
  docId: string,
  pages: readonly DocPage[],
  options: ChunkOptions = {},
): DocChunk[] {
  const result: DocChunk[] = [];
  for (const page of pages) {
    result.push(...chunkPage(docId, page, options));
  }
  return result;
}
