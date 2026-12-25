#!/usr/bin/env node
// Keeps the 2 build caches on the runner that have no size limit of their own
// within one: Gradle's build cache and Metro's kept files (metro-kept-cache.js).
// ccache keeps its own limit (setup-ccache.sh).
//
// Gradle removes an entry 7 days after its last use, Metro's kept files stay
// forever, so a busy week could fill the runner's disk. This runs before each
// Android build and removes the oldest entries of each cache until the rest
// fits. A removed entry costs 1 step that runs again, never a failed build.
//
// Overrides: GRADLE_BUILD_CACHE_MAX_MB, METRO_KEPT_CACHE_MAX_MB and
// GRADLE_USER_HOME.
const fs = require('fs');
const os = require('os');
const path = require('path');

const MB = 1024 * 1024;

const caches = [
  {
    name: 'Gradle build cache',
    folder: path.join(
      process.env.GRADLE_USER_HOME || path.join(os.homedir(), '.gradle'),
      'caches',
      'build-cache-1',
    ),
    // An entry is named after its key, 32 hex digits. Gradle's lock file, its
    // notes and an entry still being written have other names and are never
    // touched.
    entry: /^[0-9a-f]{32}$/,
    maxMb: Number(process.env.GRADLE_BUILD_CACHE_MAX_MB || 4096),
  },
  {
    name: 'Metro cache',
    // The folder android-build.yml passes to Metro.
    folder: path.join(os.homedir(), '.cache', 'metro'),
    // The key of an entry in hex, its first 2 digits as a folder.
    entry: /^[0-9a-f]{2}[/\\][0-9a-f]+$/,
    maxMb: Number(process.env.METRO_KEPT_CACHE_MAX_MB || 1024),
  },
];

for (const {name, folder, entry, maxMb} of caches) {
  const files = fs.existsSync(folder)
    ? fs.readdirSync(folder, {recursive: true}).filter(file => entry.test(file))
    : [];

  const newestFirst = files
    .map(file => path.join(folder, file))
    // Another job on this host may remove an entry meanwhile.
    .map(file => ({file, stat: fs.statSync(file, {throwIfNoEntry: false})}))
    .filter(({stat}) => stat)
    .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);

  let bytes = 0;
  let keptBytes = 0;
  let removed = 0;
  for (const {file, stat} of newestFirst) {
    bytes += stat.size;
    if (bytes > maxMb * MB) {
      fs.rmSync(file, {force: true});
      removed += 1;
    } else {
      keptBytes = bytes;
    }
  }

  console.log(
    `${name}: ${newestFirst.length - removed} entries, ` +
      `${Math.round(keptBytes / MB)} of at most ${maxMb} MB; ${removed} removed.`,
  );
}
