import {foldText} from './foldText';

const BEFORE = 24;
const LENGTH = 140;

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** A search text as `excerptAround` compares it. */
export const searchTerm = (find: string): string => foldText(oneLine(find));

/**
 * The part of `text` around the 1st place where `term` stands, on 1 line.
 * Undefined when it stands nowhere. `term` comes from `searchTerm`.
 */
export function excerptAround(text: string, term: string): string | undefined {
  const line = oneLine(text);
  const at = foldText(line).indexOf(term);
  if (at < 0) {
    return undefined;
  }
  // Folding changes the length ("ﬁ" becomes "fi"), so the place has to be
  // counted character by character.
  let start = 0;
  let folded = 0;
  for (const char of line) {
    folded += foldText(char).length;
    if (folded > at) {
      break;
    }
    start += char.length;
  }
  if (start <= BEFORE) {
    return cut(line, 0);
  }
  // Start at a whole word when there is one, as Chinese has no spaces.
  const space = line.indexOf(' ', start - BEFORE);
  const from = space >= 0 && space < start ? space + 1 : start;
  return `…${cut(line, from)}`;
}

/** Never ends in the middle of a character that takes 2 units, such as 🌊. */
const cut = (line: string, from: number) =>
  line.slice(from, from + LENGTH).replace(/[\ud800-\udbff]$/, '');
