import type {StoredDocument} from '../../repositories/DocumentRepository';
import {DocumentTextError} from '../../services/rag/documentText';
import {EmbeddingMemoryError} from '../../services/rag/embed';
import {EmptyDocumentError} from '../../services/rag/indexer';
import {foldText} from '../../utils/foldText';

/** `open`: a question can't find its text yet. */
export type DocumentFilter = 'all' | 'ready' | 'open';

export type DocumentKind = 'pdf' | 'word' | 'markdown' | 'text';

const KIND_BY_EXTENSION: Record<string, DocumentKind> = {
  pdf: 'pdf',
  docx: 'word',
  md: 'markdown',
  markdown: 'markdown',
};

const KIND_BY_MIME: Record<string, DocumentKind> = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    'word',
  'text/markdown': 'markdown',
};

export function documentKind({
  filename,
  mimeType,
}: Pick<StoredDocument, 'filename' | 'mimeType'>): DocumentKind {
  const extension = /\.([^.]+)$/.exec(filename)?.[1].toLowerCase() ?? '';
  return KIND_BY_EXTENSION[extension] ?? KIND_BY_MIME[mimeType] ?? 'text';
}

export interface DocumentQuery {
  find: string;
  filter: DocumentFilter;
  byName: boolean;
  isPreparing: (id: string) => boolean;
}

/** The documents that fit the search and the filter, newest first or by name. */
export function findDocuments(
  /** Newest first. */
  documents: readonly StoredDocument[],
  {find, filter, byName, isPreparing}: DocumentQuery,
): StoredDocument[] {
  const term = foldText(find.trim());
  const found = documents.filter(({id, filename, status}) => {
    const isReady = status === 'ready' && !isPreparing(id);
    return (
      foldText(filename).includes(term) &&
      (filter === 'all' || isReady === (filter === 'ready'))
    );
  });
  return byName
    ? found.sort((a, b) =>
        a.title.localeCompare(b.title, undefined, {numeric: true}),
      )
    : found;
}

/**
 * The picked file itself could not be read: it is only in the cloud and the
 * phone is offline, or the permission to read it ended. A full phone has the
 * same 2 codes.
 */
export function isUnreadable(error: unknown): boolean {
  const {code, message} = (error ?? {}) as {code?: string; message?: string};
  return (code === 'ENOENT' || code === 'RNFS') && !message?.includes('ENOSPC');
}

/** What went wrong, in words for the user. */
export function documentErrorText(
  error: unknown,
  copy: {noMemory: string},
  fallback: string,
): string {
  if (
    (error instanceof DocumentTextError ||
      error instanceof EmptyDocumentError) &&
    error.message
  ) {
    return error.message;
  }
  return error instanceof EmbeddingMemoryError ? copy.noMemory : fallback;
}
