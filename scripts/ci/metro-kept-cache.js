// Keeps the files Metro transformed on the CI runner's disk, so a build
// transforms only the JavaScript that changed.
//
// React Native's Gradle plugin always calls the bundler with --reset-cache, and
// Metro then empties its cache stores. This store ignores that. Emptying is
// there because Metro's own key covers the content of a file, but not the Babel
// config or the version of a Babel plugin. The version below covers those, so a
// change to one of them never finds an old result.
//
// metro.config.js loads this only when METRO_KEPT_CACHE names a folder. The
// Android build of a pull request sets it; a release and a local build don't.
// trim-build-caches.js keeps the folder within a size limit.
const {createHash} = require('crypto');
const fs = require('fs');
const path = require('path');

// What shapes a transform besides the file itself: the configs, the package
// versions (yarn.lock) with the patches on top of them, the settings for SVG
// files, and the variables babel.config.js reads.
const FILES = [
  'babel.config.js',
  'metro.config.js',
  'package.json',
  'yarn.lock',
];
const VARIABLES = ['BABEL_ENV', 'NODE_ENV', 'E2E_BUILD', 'E2E_SKIP_ONBOARDING'];

function cacheVersion(root) {
  // .svgrrc today; svgr.config.js and a few other names work too.
  const svgSettings = fs.readdirSync(root).filter(name => /svgr/.test(name));
  const patches = fs
    .readdirSync(path.join(root, 'patches'), {
      recursive: true,
      withFileTypes: true,
    })
    .filter(entry => entry.isFile())
    .map(entry => path.relative(root, path.join(entry.parentPath, entry.name)));
  // The checkout folder too: the 2 runners of a host share its disk, and a
  // result may hold the path it was made at.
  const hash = createHash('sha256').update(JSON.stringify(root));
  for (const file of [...FILES, ...svgSettings.sort(), ...patches.sort()]) {
    const content = fs.readFileSync(path.join(root, file));
    hash.update(JSON.stringify([file, content.length])).update(content);
  }
  for (const name of VARIABLES) {
    hash.update(JSON.stringify([name, process.env[name] ?? null]));
  }
  return hash.digest('hex');
}

/** The part of a Metro config that keeps the transformed files in `folder`. */
module.exports = function metroKeptCache(folder, root) {
  return {
    cacheVersion: cacheVersion(root),
    cacheStores: ({FileStore}) => {
      class KeptStore extends FileStore {
        clear() {}
        // A cache never fails a build: what can't be read is transformed again.
        async get(key) {
          try {
            return await super.get(key);
          } catch {
            return null;
          }
        }
      }
      return [new KeptStore({root: folder})];
    },
  };
};
