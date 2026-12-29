import type {MigrationItem, ScannedFile} from '../../specs/NativeModelFolder';

export interface MigrationCandidate {
  modelId: string;
  isDownloaded: boolean;
  /** Loaded, or downloading: left in place until a later start. */
  busy: boolean;
  /** The model's file in private storage, when one exists. */
  privatePath?: string;
  /** Where it goes in the visible folder. */
  visiblePath?: string;
}

/**
 * The moves to run: every downloaded, idle model that still has a private file.
 * Running the same plan again is safe; the native side skips finished moves.
 */
export const planMigration = (
  candidates: MigrationCandidate[],
): MigrationItem[] => {
  const seen = new Set<string>();
  const items: MigrationItem[] = [];
  for (const c of candidates) {
    if (!c.isDownloaded || c.busy || !c.privatePath || !c.visiblePath) {
      continue;
    }
    if (c.privatePath === c.visiblePath || seen.has(c.privatePath)) {
      continue;
    }
    seen.add(c.privatePath);
    items.push({source: c.privatePath, destination: c.visiblePath});
  }
  return items;
};

export interface FlaggedFile {
  path: string;
  name: string;
  status: string;
  error?: string;
}

export interface ScanSummary {
  /** Valid model files no model in the app points at yet. */
  toRegister: string[];
  /** Broken, partial-looking or unreadable files: listed for the user, never loaded. */
  flagged: FlaggedFile[];
  /** Total size of the valid model files in the folder. */
  totalBytes: number;
  modelCount: number;
}

const OK_STATUSES = new Set(['ok', 'imported']);
/** Import outcomes that are not a problem with the file. */
const QUIET_STATUSES = new Set(['exists']);

const nameOf = (path: string) => path.split('/').pop() ?? path;

/**
 * Folds a folder scan (and any import results) into what the app does next.
 * The scan runs after import, so its result replaces the earlier one for each path.
 */
export const summarizeScan = (
  scanned: ScannedFile[],
  imported: ScannedFile[],
  knownPaths: Iterable<string>,
): ScanSummary => {
  const known = new Set(knownPaths);
  const ok = new Map<string, number>();
  const flagged = new Map<string, FlaggedFile>();

  for (const file of [...imported, ...scanned]) {
    if (QUIET_STATUSES.has(file.status)) {
      continue;
    }
    if (OK_STATUSES.has(file.status)) {
      flagged.delete(file.path);
      ok.set(file.path, file.size);
    } else {
      ok.delete(file.path);
      flagged.set(file.path, {
        path: file.path,
        name: nameOf(file.path),
        status: file.status,
        error: file.error,
      });
    }
  }

  let totalBytes = 0;
  ok.forEach(size => {
    totalBytes += size;
  });
  return {
    toRegister: [...ok.keys()].filter(path => !known.has(path)).sort(),
    flagged: [...flagged.values()].sort((a, b) => a.path.localeCompare(b.path)),
    totalBytes,
    modelCount: ok.size,
  };
};
