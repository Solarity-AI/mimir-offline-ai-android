import {LIBRARY_CATALOG} from './libraryCatalog';
import type {Model} from './types';

export function catalogMatch(
  filename: string,
  size: number,
  hash?: string,
  repo?: string,
) {
  return LIBRARY_CATALOG.find(entry =>
    hash
      ? hash === entry.sha256
      : filename === entry.hfFilename &&
        size === entry.sizeBytes &&
        (!repo || repo === entry.hfRepo),
  );
}

/** The catalog entry of a model on the phone. */
export const catalogEntryOf = (model: Model) =>
  catalogMatch(
    model.filename,
    model.size,
    model.hash || model.hfModelFile?.lfs?.oid,
    model.hfModel?.id,
  );
