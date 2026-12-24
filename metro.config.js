const {getDefaultConfig, mergeConfig} = require('@react-native/metro-config');

//const localPackagePaths = ['localpath/code/llama.rn'];

/**
 * Metro configuration
 * https://reactnative.dev/docs/metro
 *
 * @type {import('@react-native/metro-config').MetroConfig}
 */

const defaultConfig = getDefaultConfig(__dirname);
const {assetExts, sourceExts} = defaultConfig.resolver;

// Metro sizes its transform pool from the host's cores, which a container's
// CPU cap does not change. Memory-capped builds (the release container) set
// METRO_MAX_WORKERS to keep the pool small; a --max-workers flag still wins.
const metroMaxWorkers = Number.parseInt(process.env.METRO_MAX_WORKERS, 10);

// A folder that keeps the transformed files between builds. Only the Android
// build of a pull request sets it.
const keptCacheFolder = process.env.METRO_KEPT_CACHE;

const config = {
  ...(metroMaxWorkers > 0 ? {maxWorkers: metroMaxWorkers} : {}),
  ...(keptCacheFolder
    ? require('./scripts/ci/metro-kept-cache')(keptCacheFolder, __dirname)
    : {}),
  resolver: {
    //nodeModulesPaths: [...localPackagePaths], // update to resolver
    assetExts: assetExts.filter(ext => ext !== 'svg'),
    sourceExts: [...sourceExts, 'svg'],
  },
  transformer: {
    babelTransformerPath: require.resolve(
      'react-native-svg-transformer/react-native',
    ),
    getTransformOptions: async () => ({
      transform: {
        experimentalImportSupport: false,
        inlineRequires: true,
      },
    }),
    // Make sure decorators are properly transformed
    enableBabelRuntime: true,
  },
  //watchFolders: [...localPackagePaths],
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
