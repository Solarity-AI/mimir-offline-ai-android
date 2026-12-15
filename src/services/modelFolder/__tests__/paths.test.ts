import {Platform} from 'react-native';
import * as RNFS from '@dr.pogodin/react-native-fs';

import {
  MODEL_FOLDER_MIN_ANDROID_API,
  MODEL_FOLDER_RELATIVE_PATH,
  isInModelFolder,
  isModelFolderSupported,
  isPartialPath,
  modelFolderRoot,
  sidecarPathFor,
  storageKindOf,
  toVisiblePath,
} from '../paths';

describe('modelFolder paths', () => {
  const originalOS = Platform.OS;
  const originalVersion = Platform.Version;

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', {
      value: originalOS,
      configurable: true,
    });
    Object.defineProperty(Platform, 'Version', {
      value: originalVersion,
      configurable: true,
    });
  });

  it('supports Android API 30 and above only', () => {
    Object.defineProperty(Platform, 'OS', {
      value: 'android',
      configurable: true,
    });
    Object.defineProperty(Platform, 'Version', {
      value: MODEL_FOLDER_MIN_ANDROID_API,
      configurable: true,
    });
    expect(isModelFolderSupported()).toBe(true);

    Object.defineProperty(Platform, 'Version', {
      value: MODEL_FOLDER_MIN_ANDROID_API - 1,
      configurable: true,
    });
    expect(isModelFolderSupported()).toBe(false);

    Object.defineProperty(Platform, 'OS', {value: 'ios', configurable: true});
    Object.defineProperty(Platform, 'Version', {
      value: 35,
      configurable: true,
    });
    expect(isModelFolderSupported()).toBe(false);
  });

  it('builds the visible folder root and identifies paths inside it', () => {
    expect(MODEL_FOLDER_RELATIVE_PATH).toBe('Download/Mimir/models');
    expect(modelFolderRoot()).toBe(
      `${RNFS.DownloadDirectoryPath}/Mimir/models`,
    );
    expect(isInModelFolder(`${modelFolderRoot()}/hf/a/b/m.gguf`)).toBe(true);
    expect(isInModelFolder(modelFolderRoot())).toBe(false);
    expect(isInModelFolder(`${RNFS.DocumentDirectoryPath}/models/m.gguf`)).toBe(
      false,
    );
  });

  it('detects partial downloads and derives sidecar paths', () => {
    expect(isPartialPath('/a/b/model.gguf.part')).toBe(true);
    expect(isPartialPath('/a/b/model.gguf.PART')).toBe(true);
    expect(isPartialPath('/a/b/model.gguf')).toBe(false);
    expect(sidecarPathFor('/a/b/model.gguf')).toBe('/a/b/model.gguf.json');
  });

  it('maps private model paths to visible folder paths preserving subdirectories', () => {
    const privatePath = `${RNFS.DocumentDirectoryPath}/models/hf/org/repo/model.gguf`;
    expect(toVisiblePath(privatePath)).toBe(
      `${modelFolderRoot()}/hf/org/repo/model.gguf`,
    );
    expect(
      toVisiblePath(`${RNFS.DocumentDirectoryPath}/legacy.gguf`),
    ).toBeUndefined();
    expect(toVisiblePath('/other/path/model.gguf')).toBeUndefined();
  });

  it('classifies storage kinds for load-time telemetry', () => {
    expect(storageKindOf(`${modelFolderRoot()}/local/m.gguf`)).toBe(
      'visible-folder',
    );
    expect(storageKindOf(`${RNFS.DocumentDirectoryPath}/models/m.gguf`)).toBe(
      'private',
    );
    expect(storageKindOf('/tmp/external/m.gguf')).toBe('other');
  });
});
