import type {TurboModule} from 'react-native';
import {Platform, TurboModuleRegistry} from 'react-native';

export interface ModelFolderInfo {
  /** True on Android 11+ (API 30+), where the app can own files in Download/ by path. */
  supported: boolean;
  /** Absolute path of the visible models folder. */
  path: string;
  /** The folder path as users see it, e.g. "Download/Mimir/models". */
  relativePath: string;
  /** True when the user granted the folder, so files copied in from a PC can be imported. */
  folderGranted: boolean;
  /** Automatic imports may only use the visible models directory. */
  modelsFolderGranted?: boolean;
}

export interface MigrationItem {
  source: string;
  destination: string;
}

export interface MigrationResult {
  source: string;
  destination: string;
  /** moved | missing | no-space | conflict | failed */
  status: string;
  error?: string;
}

export interface ScannedFile {
  path: string;
  size: number;
  /** ok | unreadable | not-model | size-mismatch | hash-mismatch, or an import status. */
  status: string;
  sha256?: string;
  error?: string;
}

export interface Spec extends TurboModule {
  addListener(eventName: string): void;
  removeListeners(count: number): void;

  getInfo(): Promise<ModelFolderInfo>;
  migrateModels(
    items: ReadonlyArray<MigrationItem>,
  ): Promise<MigrationResult[]>;
  scanFolder(
    fullCheck: boolean,
    skipPaths: ReadonlyArray<string>,
  ): Promise<ScannedFile[]>;
  pickFolder(): Promise<boolean>;
  importFromFolder(skipPaths: ReadonlyArray<string>): Promise<ScannedFile[]>;
  indexFiles(paths: ReadonlyArray<string>): Promise<boolean>;
  openFolder(): Promise<boolean>;
  shareFile(path: string, title: string): Promise<boolean>;
}

// Only load the module on Android
export default Platform.OS === 'android'
  ? TurboModuleRegistry.getEnforcing<Spec>('ModelFolderModule')
  : (null as any as Spec);
