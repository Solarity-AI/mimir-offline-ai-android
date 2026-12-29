import * as RNFS from '@dr.pogodin/react-native-fs';

import NativeDocumentText from '../../specs/NativeDocumentText';
import {uiStore} from '../../store';

import type {DocPage} from './chunk';
import {SAVED_PAGES} from './indexer';

const PDF = 'application/pdf';
const DOCX =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PLAIN = 'text/plain';

const TYPE_BY_EXTENSION: Record<string, string> = {
  pdf: PDF,
  docx: DOCX,
  md: PLAIN,
  markdown: PLAIN,
  txt: PLAIN,
};
const TYPE_BY_MIME: Record<string, string> = {
  [PDF]: PDF,
  [DOCX]: DOCX,
  [PLAIN]: PLAIN,
  'text/markdown': PLAIN,
};

/** Text files are decoded on the JavaScript thread, so they stay well below the PDF limit. */
export const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;

/** Why a document can't be read; each reason has its text in `documentText` of `en.json`. */
export type DocumentTextReason =
  | 'missing'
  | 'unsupported'
  | 'damaged'
  | 'protected'
  | 'tooLarge'
  | 'tooComplex'
  | 'ocrFailed';

/** The codes of `DocumentTextExtractor.kt`. */
export const REASON_BY_NATIVE_CODE: Record<string, DocumentTextReason> = {
  E_DOCUMENT_MISSING: 'missing',
  E_DOCUMENT_UNSUPPORTED: 'unsupported',
  E_DOCUMENT_DAMAGED: 'damaged',
  E_DOCUMENT_PROTECTED: 'protected',
  E_DOCUMENT_TOO_LARGE: 'tooLarge',
  E_DOCUMENT_TOO_MANY_PAGES: 'tooLarge',
  E_DOCUMENT_TOO_MUCH_TEXT: 'tooLarge',
  E_DOCUMENT_UNSAFE_ARCHIVE: 'tooComplex',
  E_DOCUMENT_TOO_SLOW: 'tooComplex',
  E_DOCUMENT_NO_MEMORY: 'tooComplex',
  E_DOCUMENT_OCR_FAILED: 'ocrFailed',
  // Only a document that the user deletes is stopped, so nobody sees this text.
  E_DOCUMENT_STOPPED: 'missing',
};

/** The message is ready to show to the user. */
export class DocumentTextError extends Error {
  readonly reason: DocumentTextReason;
  constructor(reason: DocumentTextReason) {
    super(uiStore.l10n.documentText[reason]);
    this.name = 'DocumentTextError';
    this.reason = reason;
  }
}

export interface DocumentText {
  /** Every page in order, also the ones without text, so page numbers match the file. */
  pages: DocPage[];
  /** Tells the user why there is nothing to search; only set when no page has text. */
  notice?: string;
}

function toPath(pathOrUri: string): string {
  if (!pathOrUri.startsWith('file://')) {
    return pathOrUri;
  }
  const path = pathOrUri.slice('file://'.length);
  try {
    return decodeURIComponent(path);
  } catch {
    // A plain path behind `file://` with a "%" in a name.
    return path;
  }
}

function typeOf(path: string, mimeType?: string): string {
  const extension = /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? '';
  const type =
    TYPE_BY_EXTENSION[extension] ?? TYPE_BY_MIME[mimeType?.toLowerCase() ?? ''];
  if (!type) {
    throw new DocumentTextError('unsupported');
  }
  return type;
}

/** Where the Turkish code page of Windows (1254) differs from `latin1`. */
const WINDOWS_LETTERS: Record<string, string> = {
  Ð: 'Ğ',
  Ý: 'İ',
  Þ: 'Ş',
  ð: 'ğ',
  ý: 'ı',
  þ: 'ş',
  '\u0080': '€',
  '\u0085': '…',
  '\u0091': '‘',
  '\u0092': '’',
  '\u0093': '“',
  '\u0094': '”',
  '\u0095': '•',
  '\u0096': '–',
  '\u0097': '—',
};

/** The text of a file that starts with the mark of UTF-16; `bytes` has 1 letter for each byte. */
function decodeUtf16(bytes: string): string {
  const lowFirst = bytes.startsWith('ÿþ');
  let text = '';
  for (let i = 2; i + 1 < bytes.length; i += 2) {
    const [first, second] = [bytes.charCodeAt(i), bytes.charCodeAt(i + 1)];
    text += String.fromCharCode(
      lowFirst ? first + second * 256 : first * 256 + second,
    );
  }
  return text;
}

async function readTextFile(path: string): Promise<DocPage[]> {
  const file = await RNFS.stat(path).catch(() => null);
  if (!file?.isFile()) {
    throw new DocumentTextError('missing');
  }
  if (file.size > MAX_TEXT_FILE_BYTES) {
    throw new DocumentTextError('tooLarge');
  }
  const read = (encoding: 'utf8' | 'ascii') =>
    RNFS.readFile(path, encoding).catch(() => {
      throw new DocumentTextError('damaged');
    });
  let text = await read('utf8');
  if (text.includes('\uFFFD')) {
    // Not UTF-8. The library reads `ascii` as `latin1`: 1 letter for each byte.
    const bytes = await read('ascii');
    if (/^(ÿþ|þÿ)/.test(bytes)) {
      text = decodeUtf16(bytes);
    } else if (!/[\u0080-\uFFFC]/.test(text)) {
      // With a good letter outside of ASCII it is UTF-8 with a damaged place.
      text = bytes.replace(
        /[ÐÝÞðýþ\u0080-\u009F]/g,
        letter => WINDOWS_LETTERS[letter] ?? letter,
      );
    }
  }
  if (text.includes('\u0000')) {
    // Not text at all, whatever its name says.
    throw new DocumentTextError('damaged');
  }
  return [{page: 1, text: text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')}];
}

/** Raise it when `extractPages` gives other pages for the same file. */
const SAVED_PAGES_VERSION = 2;

function isSavedPage(value: unknown): value is DocPage {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as DocPage).page === 'number' &&
    Number.isInteger((value as DocPage).page) &&
    (value as DocPage).page >= 1 &&
    typeof (value as DocPage).text === 'string'
  );
}

async function readSavedPages(path: string): Promise<DocPage[] | null> {
  try {
    const saved = JSON.parse(await RNFS.readFile(path + SAVED_PAGES, 'utf8'));
    if (
      typeof saved !== 'object' ||
      saved === null ||
      saved.version !== SAVED_PAGES_VERSION ||
      !Array.isArray(saved.pages) ||
      !saved.pages.every(isSavedPage)
    ) {
      return null;
    }
    return saved.pages;
  } catch {
    // Not there, or cut short when the app was closed.
    return null;
  }
}

async function savePages(path: string, pages: DocPage[]): Promise<void> {
  const text = JSON.stringify({version: SAVED_PAGES_VERSION, pages});
  if (text.length > MAX_TEXT_FILE_BYTES) {
    // Too much for the JavaScript thread. A scan has 300 pages at most and stays below.
    return;
  }
  try {
    await RNFS.writeFile(path + SAVED_PAGES, text, 'utf8');
    if (!(await RNFS.exists(path))) {
      // The document was deleted in the meantime.
      await RNFS.unlink(path + SAVED_PAGES);
    }
  } catch (error) {
    console.warn('The pages of a document were not saved:', error);
  }
}

/** The files that are being read, by path: a 2nd caller gets the same pages. */
const reading = new Map<string, Promise<DocPage[]>>();

function readNativeOnce(path: string, type: string): Promise<DocPage[]> {
  let pages = reading.get(path);
  if (!pages) {
    pages = readNative(path, type).finally(() => reading.delete(path));
    reading.set(path, pages);
  }
  return pages;
}

/** A scan takes minutes to read, so the pages are kept for the next time. */
async function readNative(path: string, type: string): Promise<DocPage[]> {
  if (!NativeDocumentText) {
    throw new DocumentTextError('unsupported');
  }
  const saved = await readSavedPages(path);
  if (saved) {
    return saved;
  }
  try {
    const pages = await NativeDocumentText.extractPages(path, type);
    await savePages(path, pages);
    return pages;
  } catch (e) {
    const code = (e as {code?: string} | null)?.code ?? '';
    throw new DocumentTextError(REASON_BY_NATIVE_CODE[code] ?? 'damaged');
  }
}

/** Stops `readDocumentText` for this file: a long scan takes minutes to read. */
export function stopReadingDocument(pathOrUri: string): void {
  NativeDocumentText?.stopReading(toPath(pathOrUri));
}

/**
 * The text of a PDF, DOCX, Markdown or plain text file, page by page and
 * without a network. Throws only `DocumentTextError`.
 */
export async function readDocumentText(
  pathOrUri: string,
  mimeType?: string,
): Promise<DocumentText> {
  const path = toPath(pathOrUri);
  const type = typeOf(path, mimeType);
  const pages =
    type === PLAIN
      ? await readTextFile(path)
      : await readNativeOnce(path, type);
  if (pages.some(({text}) => text.trim() !== '')) {
    return {pages};
  }
  const {noText, empty} = uiStore.l10n.documentText;
  return {pages, notice: type === PDF ? noText : empty};
}
