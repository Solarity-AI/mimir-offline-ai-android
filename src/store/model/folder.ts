// Where the model files are: their paths, the visible model folder and its scans.
// ModelStore holds the state and calls these functions with itself.

import {Platform, NativeEventEmitter} from 'react-native';
import * as RNFS from '@dr.pogodin/react-native-fs';
import {runInAction} from 'mobx';
import {inferRepoFromModelId} from '../../utils';
import {isModelFilePath} from '../../utils/pathGuard';
import {downloadManager, expectedModelSha256} from '../../services/downloads';
import {
  MigrationCandidate,
  buildSidecar,
  isInModelFolder,
  isModelFolderSupported,
  planMigration,
  serializeSidecar,
  sidecarPathFor,
  summarizeScan,
  toVisiblePath,
} from '../../services/modelFolder';
import NativeModelFolder, {
  type MigrationResult,
  type ScannedFile,
} from '../../specs/NativeModelFolder';
import {Model, ModelOrigin} from '../../utils/types';

import type {ModelStore} from '../ModelStore';

export async function relocateLegacyPresetFiles(store: ModelStore) {
  if (Platform.OS !== 'ios') {
    return;
  }
  const documents = RNFS.DocumentDirectoryPath;
  const legacyPathOf = (model: Model) => `${documents}/${model.filename}`;
  const presets = store.models.filter(
    model => model.origin === ModelOrigin.PRESET && model.filename,
  );
  for (const model of presets) {
    const legacyPath = legacyPathOf(model);
    const targetDir = `${documents}/models/preset/${model.author || 'unknown'}`;
    const targetPath = `${targetDir}/${model.filename}`;
    if (!isModelFilePath(legacyPath) || !isModelFilePath(targetPath)) {
      continue;
    }
    try {
      if (
        !(await RNFS.exists(legacyPath)) ||
        downloadManager.isDownloading(model.id)
      ) {
        continue;
      }
      if (await RNFS.exists(targetPath)) {
        console.warn(
          '[ModelStore] Legacy preset not moved, target exists:',
          legacyPath,
          targetPath,
        );
        continue;
      }
      await RNFS.mkdir(targetDir);
      if (store.context || store.isContextLoading || store.benchmarkActive) {
        return;
      }
      await RNFS.moveFile(legacyPath, targetPath);
      for (const sharer of presets) {
        if (legacyPathOf(sharer) === legacyPath) {
          await store.checkFileExists(sharer);
        }
      }
    } catch (error) {
      console.warn(
        '[ModelStore] Legacy preset relocation failed:',
        model.id,
        error,
      );
    }
  }
}

/**
 * Determines the full path for a model file on the device's storage.
 * This path is used for multiple purposes:
 * - As the destination path when downloading a model
 * - To check if a model is downloaded (by checking file existence at this path)
 * - To access the model file for operations like context initialization or deletion
 *
 * Path structure varies by model origin:
 * - LOCAL: Uses the model's fullPath property
 * - PRESET: Checks both legacy path (DocumentDirectoryPath/filename) and
 *          new path (DocumentDirectoryPath/models/preset/author/filename)
 * - HF: Uses DocumentDirectoryPath/models/hf/author/filename
 *
 * IMPORTANT: This logic is duplicated in native Swift code for iOS Shortcuts
 * See: ios/PocketPal/AppIntents/PalDataProvider.swift - parseModelPath() method
 * If we modify this function, we need to update the Swift version as well.
 *
 * @param model - The model object containing necessary metadata (origin, filename, author, etc.)
 * @returns Promise<string> - The full path where the model file is or should be stored
 * @throws Error if filename is undefined or if fullPath is undefined for local models
 */
export async function getModelFullPath(
  store: ModelStore,
  model: Model,
): Promise<string> {
  // For local models, use the fullPath
  if (model.isLocal || model.origin === ModelOrigin.LOCAL) {
    if (!model.fullPath) {
      throw new Error('Full path is undefined for local model');
    }
    return store.resolveLocalModelPath(model);
  }

  if (!model.filename) {
    throw new Error('Model filename is undefined');
  }

  // For preset models, check both old and new paths
  if (model.origin === ModelOrigin.PRESET) {
    const author = model.author || 'unknown';
    const repo = model.repo || 'unknown';

    // Very old path (deprecated, for backwards compatibility)
    const veryOldPath = `${RNFS.DocumentDirectoryPath}/${model.filename}`;

    // Old path (deprecated, for backwards compatibility)
    const oldPath = `${RNFS.DocumentDirectoryPath}/models/preset/${author}/${model.filename}`;

    // New path structure includes repository name
    const newPath = `${RNFS.DocumentDirectoryPath}/models/preset/${author}/${repo}/${model.filename}`;

    if (isModelFolderSupported()) {
      return store.resolveInModelFolder(newPath, [
        veryOldPath,
        oldPath,
        newPath,
      ]);
    }

    // Check if file exists at very old path first (for backwards compatibility)
    try {
      if (await RNFS.exists(veryOldPath)) {
        return veryOldPath;
      }
    } catch (err) {
      console.log('Error checking very old preset path:', err);
    }

    // Check if file exists at old path (for backwards compatibility)
    try {
      if (await RNFS.exists(oldPath)) {
        return oldPath;
      }
    } catch (err) {
      console.log('Error checking old preset path:', err);
    }

    // Otherwise use new path
    return newPath;
  }

  // For HF models, use author/repo/model structure with backwards compatibility
  if (model.origin === ModelOrigin.HF) {
    const author = model.author || 'unknown';

    // Try to get repo from model, or infer from model.id, or fallback to 'unknown'
    let repo = model.repo;
    if (!repo) {
      repo = inferRepoFromModelId(model.id) || 'unknown';
    }

    // Old path structure (for backwards compatibility)
    const oldPath = `${RNFS.DocumentDirectoryPath}/models/hf/${author}/${model.filename}`;

    // New path structure includes repository name
    const newPath = `${RNFS.DocumentDirectoryPath}/models/hf/${author}/${repo}/${model.filename}`;

    if (isModelFolderSupported()) {
      return store.resolveInModelFolder(newPath, [oldPath, newPath]);
    }

    // Check if file exists at old path (backwards compatibility)
    // This handles: existing downloads, models after reset, models after app update
    try {
      if (await RNFS.exists(oldPath)) {
        return oldPath;
      }
    } catch (err) {
      console.log('Error checking old HF model path:', err);
    }

    // Otherwise use new path
    return newPath;
  }

  // Fallback (shouldn't reach here)
  console.error('should not reach here. model: ', model);
  return `${RNFS.DocumentDirectoryPath}/${model.filename}`;
}

/**
 * Android 11+: a model lives in the visible folder (Download/Mimir/models,
 * same layout as private `models/`). A model not migrated yet still resolves
 * to its private file, so it keeps loading while the move waits; a new
 * download goes to the visible folder.
 */
export async function resolveInModelFolder(
  store: ModelStore,
  canonicalPrivatePath: string,
  privatePaths: string[],
): Promise<string> {
  const visiblePath = toVisiblePath(canonicalPrivatePath);
  const candidates = visiblePath
    ? [visiblePath, ...privatePaths]
    : privatePaths;
  for (const path of candidates) {
    try {
      if (await RNFS.exists(path)) {
        return path;
      }
    } catch (err) {
      console.log('Error checking model path:', err);
    }
  }
  return visiblePath ?? canonicalPrivatePath;
}

/**
 * The model's file in private storage and where it belongs in the visible
 * folder, for the migration. Undefined fields when there is nothing to move.
 */
export async function migrationCandidateFor(
  store: ModelStore,
  model: Model,
): Promise<MigrationCandidate> {
  const candidate: MigrationCandidate = {
    modelId: model.id,
    isDownloaded: model.isDownloaded,
    busy:
      model.id === store.activeModelId ||
      model.id === store.loadingModel?.id ||
      downloadManager.isDownloading(model.id),
  };
  const documents = RNFS.DocumentDirectoryPath;
  const author = model.author || 'unknown';
  let canonical: string | undefined;
  let privatePaths: string[] = [];
  if (model.isLocal || model.origin === ModelOrigin.LOCAL) {
    if (model.fullPath && !isInModelFolder(model.fullPath)) {
      canonical = model.fullPath;
      privatePaths = [model.fullPath];
    }
  } else if (model.filename && model.origin === ModelOrigin.PRESET) {
    const repo = model.repo || 'unknown';
    canonical = `${documents}/models/preset/${author}/${repo}/${model.filename}`;
    privatePaths = [
      `${documents}/${model.filename}`,
      `${documents}/models/preset/${author}/${model.filename}`,
      canonical,
    ];
  } else if (model.filename && model.origin === ModelOrigin.HF) {
    const repo = model.repo || inferRepoFromModelId(model.id) || 'unknown';
    canonical = `${documents}/models/hf/${author}/${repo}/${model.filename}`;
    privatePaths = [
      `${documents}/models/hf/${author}/${model.filename}`,
      canonical,
    ];
  }
  if (!canonical) {
    return candidate;
  }
  for (const path of privatePaths) {
    try {
      if (await RNFS.exists(path)) {
        candidate.privatePath = path;
        break;
      }
    } catch (err) {
      console.log('Error checking private model path:', err);
    }
  }
  candidate.visiblePath = toVisiblePath(canonical);
  return candidate;
}

/**
 * Re-anchors a LOCAL model's stored absolute path onto the current app
 * container.
 *
 * `fullPath` is persisted verbatim when the file is imported. On iOS the app
 * container UUID can change (OS upgrade, backup/restore, reinstall), which
 * invalidates every stored absolute path even though the file is still on
 * disk under the new container. Imported models are copied into
 * `<DocumentDirectoryPath>/models/local`, so the segment from `models/local`
 * onward is stable and can be re-joined to the *current* documents path.
 *
 * Returns the recovered path (persistence is batched via
 * flushPendingLocalPathRecoveries) when the original is missing but the
 * re-anchored one exists; otherwise returns the stored path unchanged so
 * existing not-found handling still applies.
 *
 * IMPORTANT: this re-anchoring is duplicated in native Swift for iOS
 * Shortcuts — see the LOCAL branch of parseModelPath() in
 * ios/PocketPal/AppIntents/PalDataProvider.swift. Keep the two in sync; the
 * shared '/models/local/' marker must match on both sides.
 */
export async function resolveLocalModelPath(
  store: ModelStore,
  model: Model,
): Promise<string> {
  const storedPath = model.fullPath!;

  // A rejected exists() must not escape: getModelFullPath is treated as
  // non-throwing by every consumer, and deleteModel awaits it *outside* its
  // try (a throw would abort the delete before the unlink). An indeterminate
  // check is degraded to "not present" — recovery is attempted, and if it is
  // also indeterminate we fall through to the stored path so the existing
  // not-found handling still applies.
  const pathExists = async (path: string): Promise<boolean> => {
    try {
      return await RNFS.exists(path);
    } catch (err) {
      console.warn(
        '[ModelStore] exists() check failed while resolving local path:',
        {modelId: model.id, path, err},
      );
      return false;
    }
  };

  if (await pathExists(storedPath)) {
    return storedPath;
  }

  const marker = '/models/local/';
  const markerIndex = storedPath.indexOf(marker);
  if (markerIndex === -1) {
    return storedPath;
  }

  const recoveredPath = `${RNFS.DocumentDirectoryPath}${storedPath.slice(
    markerIndex,
  )}`;
  if (recoveredPath === storedPath || !(await pathExists(recoveredPath))) {
    return storedPath;
  }

  console.log(
    '[ModelStore] Recovered local model path after container change:',
    {modelId: model.id, from: storedPath, to: recoveredPath},
  );
  // Defer the write: flushPendingLocalPathRecoveries applies every recovery
  // from a refresh pass in a single runInAction. Callers use the returned
  // path immediately, so deferring persistence changes nothing they observe.
  store.pendingLocalPathRecoveries.set(model, recoveredPath);
  return recoveredPath;
}

/**
 * Applies every path recovered since the last flush in one runInAction, so a
 * container change that invalidates N local paths persists once rather than N
 * times. Called after refreshDownloadStatuses settles; entries for models no
 * longer in the store are dropped.
 */
export function flushPendingLocalPathRecoveries(store: ModelStore) {
  if (store.pendingLocalPathRecoveries.size === 0) {
    return;
  }
  const recoveries = Array.from(store.pendingLocalPathRecoveries.entries());
  store.pendingLocalPathRecoveries.clear();
  runInAction(() => {
    for (const [model, recoveredPath] of recoveries) {
      if (store.models.includes(model)) {
        model.fullPath = recoveredPath;
      }
    }
  });
}

export async function checkFileExists(store: ModelStore, model: Model) {
  const filePath = await store.getModelFullPath(model);
  // A file a folder scan flagged as broken is never offered for loading.
  const exists =
    (await RNFS.exists(filePath)) && !store.blockedModelPaths.has(filePath);

  // Don't mark as downloaded if currently downloading
  if (exists && !downloadManager.isDownloading(model.id)) {
    if (!model.isDownloaded) {
      console.log(
        'checkFileExists: marking as downloaded - this should not happen:',
        model.id,
      );
      runInAction(() => {
        model.isDownloaded = true;
      });
    }
  } else {
    runInAction(() => {
      model.isDownloaded = false;
    });
  }
}

export async function refreshDownloadStatuses(store: ModelStore) {
  // Await every check: callers (notably initializeStore, which then runs
  // removeInvalidLocalModels) depend on isDownloaded being settled before they
  // prune.
  //
  // Each check is isolated: a single failure (e.g. an RNFS error, or a local
  // model with no fullPath) must not abort the others, and must leave
  // isDownloaded untouched rather than defaulting it to false — an
  // indeterminate result is not evidence the file is gone.
  await Promise.all(
    store.models.map(model =>
      store.checkFileExists(model).catch(error => {
        console.warn(
          '[ModelStore] Could not determine file status for model:',
          model.id,
          error,
        );
      }),
    ),
  );
  // Persist every path re-anchored during the pass in a single write.
  store.flushPendingLocalPathRecoveries();
}

export async function initializeDownloadStatus(store: ModelStore) {
  await store.refreshDownloadStatuses();
}

/**
 * Runs `task` with the folder's progress events mirrored into
 * `modelFolder.progress`; one folder task at a time.
 */
export async function withModelFolderTask<T>(
  store: ModelStore,
  task: () => Promise<T>,
): Promise<T | undefined> {
  if (!isModelFolderSupported() || store.modelFolder.busy) {
    return undefined;
  }
  runInAction(() => {
    store.modelFolder.busy = true;
  });
  const emitter = new NativeEventEmitter(NativeModelFolder as any);
  const subscription = emitter.addListener(
    'onModelFolderProgress',
    (rawEvent: unknown) => {
      const event = rawEvent as {
        phase: string;
        bytes?: number;
        totalBytes?: number;
        index: number;
        total: number;
        name: string;
      };
      runInAction(() => {
        store.modelFolder.progress =
          event.index < event.total
            ? {
                phase: event.phase,
                bytes: event.bytes,
                totalBytes: event.totalBytes,
                index: event.index,
                total: event.total,
                name: event.name,
              }
            : undefined;
      });
    },
  );
  try {
    return await task();
  } finally {
    subscription?.remove();
    runInAction(() => {
      store.modelFolder.busy = false;
      store.modelFolder.progress = undefined;
    });
  }
}

/** Writes `<file>.json` next to a model in the visible folder, unless one is there. */
export async function writeModelSidecar(
  store: ModelStore,
  model: Model,
  path: string,
) {
  if (!isInModelFolder(path)) {
    return;
  }
  const sidecarPath = sidecarPathFor(path);
  try {
    if (await RNFS.exists(sidecarPath)) {
      return;
    }
    const stat = await RNFS.stat(path);
    const name = path.split('/').pop() ?? path;
    const sidecar = buildSidecar(
      model,
      name,
      Number(stat.size) || 0,
      expectedModelSha256(model),
    );
    await RNFS.writeFile(sidecarPath, serializeSidecar(sidecar), 'utf8');
    await NativeModelFolder.indexFiles([sidecarPath]);
  } catch (error) {
    console.warn('[ModelStore] Could not write the model sidecar:', error);
  }
}

/**
 * Moves downloaded models from private storage into the visible folder.
 * Copy, verify, rename, then delete: a kill at any step resumes on the next
 * start, and a model keeps loading from wherever its file is meanwhile.
 */
export async function migrateModelsToVisibleFolder(store: ModelStore) {
  await store.withModelFolderTask(async () => {
    const candidates = await Promise.all(
      store.models.map(model =>
        store.migrationCandidateFor(model).catch(() => undefined),
      ),
    );
    const items = planMigration(
      candidates.filter((c): c is MigrationCandidate => !!c),
    );
    const waiting = candidates.filter(c => c?.busy && c.privatePath).length;
    if (items.length === 0) {
      runInAction(() => {
        store.modelFolder.lastMigration = {moved: 0, waiting};
      });
      return;
    }
    const results: MigrationResult[] =
      await NativeModelFolder.migrateModels(items);
    const moved = results.filter(r => r.status === 'moved');
    runInAction(() => {
      for (const result of moved) {
        for (const model of store.models) {
          if (model.fullPath === result.source) {
            model.fullPath = result.destination;
          }
        }
      }
      store.modelFolder.lastMigration = {
        moved: moved.length,
        waiting: waiting + results.length - moved.length,
      };
    });
    for (const result of moved) {
      const model = store.models.find(
        m =>
          m.fullPath === result.destination ||
          candidates.some(
            c => c?.modelId === m.id && c.privatePath === result.source,
          ),
      );
      if (model) {
        await store.writeModelSidecar(model, result.destination);
      }
    }
    await store.refreshDownloadStatuses();
  });
}

/**
 * Checks every model file in the visible folder: GGUF magic, the sidecar's
 * size and, on a full check, its SHA-256. With `importForeign`, files copied
 * in from a PC (or left by an earlier install) are imported first through
 * the folder grant. Valid files no model points at become local models;
 * broken ones are flagged and never loaded.
 */
export async function rescanModelFolder(
  store: ModelStore,
  {
    fullCheck = false,
    importForeign = false,
  }: {fullCheck?: boolean; importForeign?: boolean | 'models'} = {},
) {
  await store.withModelFolderTask(async () => {
    const info = await NativeModelFolder.getInfo();
    runInAction(() => {
      store.modelFolder.path = info.path;
      store.modelFolder.relativePath = info.relativePath;
      store.modelFolder.folderGranted = info.folderGranted;
      store.modelFolder.modelsFolderGranted = info.modelsFolderGranted;
    });
    const imported: ScannedFile[] =
      info.folderGranted &&
      (importForeign === true ||
        (importForeign === 'models' && info.modelsFolderGranted))
        ? await NativeModelFolder.importFromFolder([])
        : [];
    const scanned: ScannedFile[] = await NativeModelFolder.scanFolder(
      fullCheck,
      [],
    );
    const knownPaths = await Promise.all(
      store.models.map(model =>
        store.getModelFullPath(model).catch(() => undefined),
      ),
    );
    const summary = summarizeScan(
      scanned,
      imported,
      knownPaths.filter((p): p is string => !!p),
    );
    runInAction(() => {
      store.blockedModelPaths = new Set(summary.flagged.map(f => f.path));
      store.modelFolder.flagged = summary.flagged;
      store.modelFolder.totalBytes = summary.totalBytes;
      store.modelFolder.modelCount = summary.modelCount;
    });
    // Use the digest computed from the actual import, even after a rename.
    // A quick scan alone can return an unchecked value from a sidecar.
    const digests = new Map(
      imported
        .filter(file => file.status === 'imported' && file.sha256)
        .map(file => [file.path, file.sha256]),
    );
    for (const path of summary.toRegister) {
      await store.addLocalModel(path, digests.get(path));
    }
    await store.refreshDownloadStatuses();
  });
}

/**
 * After a model in the visible folder is deleted: removes its `<file>.json`
 * and tells the media index, so a PC over USB stops showing both.
 */
export async function removeModelSidecar(store: ModelStore, filePath: string) {
  if (!isInModelFolder(filePath)) {
    return;
  }
  const sidecarPath = sidecarPathFor(filePath);
  try {
    if (await RNFS.exists(sidecarPath)) {
      await RNFS.unlink(sidecarPath);
    }
    await NativeModelFolder.indexFiles([filePath, sidecarPath]);
  } catch (error) {
    console.warn('[ModelStore] Could not remove the model sidecar:', error);
  }
}

/** Opens the folder in the system file manager. */
export async function openModelFolder(): Promise<boolean> {
  if (!isModelFolderSupported()) {
    return false;
  }
  return NativeModelFolder.openFolder();
}

/** Shares (exports) a model file from the visible folder. */
export async function shareModelFile(
  store: ModelStore,
  model: Model,
): Promise<boolean> {
  if (!isModelFolderSupported()) {
    return false;
  }
  const path = await store.getModelFullPath(model);
  if (!isInModelFolder(path)) {
    return false;
  }
  return NativeModelFolder.shareFile(path, model.name);
}

/** Asks the user once for the folder, so files copied in from a PC can be imported. */
export async function grantModelFolder(store: ModelStore): Promise<boolean> {
  if (!isModelFolderSupported()) {
    return false;
  }
  const granted = await NativeModelFolder.pickFolder();
  runInAction(() => {
    store.modelFolder.folderGranted = granted;
  });
  return granted;
}

/** Start-up work for the visible folder: migrate, then a quick scan. */
export async function startModelFolder(store: ModelStore) {
  if (!isModelFolderSupported()) {
    return;
  }
  try {
    await store.migrateModelsToVisibleFolder();
    await store.rescanModelFolder({fullCheck: false, importForeign: false});
  } catch (error) {
    console.warn('[ModelStore] Models folder start-up failed:', error);
  }
}

export function removeInvalidLocalModels(store: ModelStore) {
  runInAction(() => {
    store.models = store.models.filter(model => {
      // Keep all non-local models (preset and HF)
      if (!(model.isLocal || model.origin === ModelOrigin.LOCAL)) {
        return true;
      }
      // For local models, isDownloaded==true means the file exists, otherwise
      // it's invalid. Callers must let refreshDownloadStatuses settle first —
      // it re-anchors stale container paths (resolveLocalModelPath) so a
      // recoverable model is not treated as missing here.
      if (model.isDownloaded) {
        return true;
      }
      // Dropping a local model is unrecoverable (there is no download URL to
      // re-fetch from), so make it visible rather than silent.
      console.warn(
        '[ModelStore] Removing local model whose file is no longer present:',
        {modelId: model.id, name: model.name, fullPath: model.fullPath},
      );
      return false;
    });
  });
}
