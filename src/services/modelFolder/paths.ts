import {Platform} from 'react-native';
import * as RNFS from '@dr.pogodin/react-native-fs';

/**
 * The user-visible models folder: `Download/Mimir/models` on the phone's shared
 * storage, visible in the Files app and over USB (MTP). Android 11+ only: there
 * the app can own files in Download/ by path, so llama.rn keeps loading them by
 * path with mmap. Older Android keeps models in private storage.
 */
export const MODEL_FOLDER_RELATIVE_PATH = 'Download/Mimir/models';
export const MODEL_FOLDER_MIN_ANDROID_API = 30;
/** A download (#11) or copy still in progress; never listed or loaded. */
export const PARTIAL_SUFFIX = '.part';
/** Metadata written next to each model: `<file>.json`. */
export const SIDECAR_SUFFIX = '.json';

export type ModelStorageKind = 'visible-folder' | 'private' | 'other';

export const isModelFolderSupported = (): boolean =>
  Platform.OS === 'android' &&
  typeof Platform.Version === 'number' &&
  Platform.Version >= MODEL_FOLDER_MIN_ANDROID_API;

export const modelFolderRoot = (): string =>
  `${RNFS.DownloadDirectoryPath}/Mimir/models`;

const privateModelsRoot = () => `${RNFS.DocumentDirectoryPath}/models`;

export const isInModelFolder = (path: string): boolean =>
  !!RNFS.DownloadDirectoryPath && path.startsWith(`${modelFolderRoot()}/`);

export const isPartialPath = (path: string): boolean =>
  path.toLowerCase().endsWith(PARTIAL_SUFFIX);

export const sidecarPathFor = (modelPath: string): string =>
  `${modelPath}${SIDECAR_SUFFIX}`;

/**
 * Where a private model file lives in the visible folder: the layout under
 * `models/` (hf/<author>/<repo>/<file>, preset/..., local/<file>) is kept, so
 * two repos with the same file name never collide. Undefined for a path
 * outside private `models/`.
 */
export const toVisiblePath = (privatePath: string): string | undefined => {
  const prefix = `${privateModelsRoot()}/`;
  if (!privatePath.startsWith(prefix)) {
    return undefined;
  }
  return `${modelFolderRoot()}/${privatePath.slice(prefix.length)}`;
};

/** Which storage a model path is in, for the load-time measurement. */
export const storageKindOf = (path: string): ModelStorageKind => {
  if (isInModelFolder(path)) {
    return 'visible-folder';
  }
  if (path.startsWith(`${RNFS.DocumentDirectoryPath}/`)) {
    return 'private';
  }
  return 'other';
};
