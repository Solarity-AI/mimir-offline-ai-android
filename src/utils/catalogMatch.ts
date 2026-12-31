import {LIBRARY_CATALOG} from './libraryCatalog';
import type {RecommendedModelEntry} from './recommendedModels';
import type {Model} from './types';

// A known hash identifies a renamed file and rules out a different file
// published under the same name.
function matchesFile(
  entry: RecommendedModelEntry,
  filename: string,
  size: number,
  hash?: string,
  repo?: string,
) {
  return hash
    ? hash === entry.sha256
    : filename === entry.hfFilename &&
        size === entry.sizeBytes &&
        (!repo || repo === entry.hfRepo);
}

export function catalogMatch(
  filename: string,
  size: number,
  hash?: string,
  repo?: string,
) {
  return LIBRARY_CATALOG.find(entry =>
    matchesFile(entry, filename, size, hash, repo),
  );
}

export const matchesCatalogModel = (
  model: Model,
  entry: RecommendedModelEntry,
) =>
  matchesFile(
    entry,
    model.filename,
    model.size,
    model.hash || model.hfModelFile?.lfs?.oid,
    model.hfModel?.id,
  );

/** The catalog entry of a model on the phone. */
export const catalogEntryOf = (model: Model) =>
  LIBRARY_CATALOG.find(entry => matchesCatalogModel(model, entry));
