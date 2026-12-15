import * as RNFS from '@dr.pogodin/react-native-fs';

// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;

export const isSafePathSegment = (
  v: unknown,
  {allowBackslash = false}: {allowBackslash?: boolean} = {},
): v is string =>
  typeof v === 'string' &&
  v.length > 0 &&
  !v.includes('/') &&
  (allowBackslash || !v.includes('\\')) &&
  !CONTROL_CHARACTER.test(v) &&
  // With separators already disallowed, only an exact "."/".." segment can
  // traverse — reject those, but allow a literal ".." inside a longer name.
  v !== '.' &&
  v !== '..';

// Picked local files may carry a backslash in their name, so it is allowed under models/.
// Very old presets live at the Documents root.
// On Android 11+ models live in the visible Download/Mimir/models folder too.
export const isModelFilePath = (path: string): boolean => {
  const documents = `${RNFS.DocumentDirectoryPath}/`;
  const models = `${documents}models/`;
  const visibleModels = RNFS.DownloadDirectoryPath
    ? `${RNFS.DownloadDirectoryPath}/Mimir/models/`
    : undefined;
  const root = path.startsWith(models)
    ? models
    : visibleModels && path.startsWith(visibleModels)
      ? visibleModels
      : undefined;
  if (root) {
    return path
      .slice(root.length)
      .split('/')
      .every(segment => isSafePathSegment(segment, {allowBackslash: true}));
  }
  const name = path.slice(documents.length);
  return (
    path.startsWith(documents) &&
    isSafePathSegment(name) &&
    name.toLowerCase().endsWith('.gguf')
  );
};
