import * as RNFS from '@dr.pogodin/react-native-fs';

import NativeDocumentText from '../../specs/NativeDocumentText';
import {uiStore} from '../../store';

import type {DocPage} from './chunk';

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
  | 'tooComplex';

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

async function readTextFile(path: string): Promise<DocPage[]> {
  const file = await RNFS.stat(path).catch(() => null);
  if (!file?.isFile()) {
    throw new DocumentTextError('missing');
  }
  if (file.size > MAX_TEXT_FILE_BYTES) {
    throw new DocumentTextError('tooLarge');
  }
  const text = await RNFS.readFile(path, 'utf8').catch(() => {
    throw new DocumentTextError('damaged');
  });
  if (text.includes('\u0000')) {
    // Not text at all, whatever its name says.
    throw new DocumentTextError('damaged');
  }
  return [{page: 1, text: text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')}];
}

async function readNative(path: string, type: string): Promise<DocPage[]> {
  if (!NativeDocumentText) {
    throw new DocumentTextError('unsupported');
  }
  try {
    return await NativeDocumentText.extractPages(path, type);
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
    type === PLAIN ? await readTextFile(path) : await readNative(path, type);
  if (pages.some(({text}) => text.trim() !== '')) {
    return {pages};
  }
  const {noText, empty} = uiStore.l10n.documentText;
  return {pages, notice: type === PDF ? noText : empty};
}
