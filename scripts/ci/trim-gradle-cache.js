#!/usr/bin/env node
// Keeps Gradle's build cache on the runner within a size limit.
//
// Gradle removes an entry 7 days after its last use and knows no size limit, so
// a busy week could fill the runner's disk. This runs before each Android build
// and removes the oldest entries until the rest fits. A removed entry costs 1
// task that runs again, never a failed build.
//
// Overrides: GRADLE_BUILD_CACHE_MAX_MB and GRADLE_USER_HOME.
const fs = require('fs');
const os = require('os');
const path = require('path');

const MB = 1024 * 1024;
const maxMb = Number(process.env.GRADLE_BUILD_CACHE_MAX_MB || 4096);
const folder = path.join(
  process.env.GRADLE_USER_HOME || path.join(os.homedir(), '.gradle'),
  'caches',
  'build-cache-1',
);

// An entry is named after its key, 32 hex digits. Gradle's lock file, its notes
// and an entry still being written have other names and are never touched.
const names = fs.existsSync(folder)
  ? fs.readdirSync(folder).filter(name => /^[0-9a-f]{32}$/.test(name))
  : [];

const newestFirst = names
  .map(name => path.join(folder, name))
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
  `Gradle build cache: ${newestFirst.length - removed} entries, ` +
    `${Math.round(keptBytes / MB)} of at most ${maxMb} MB; ${removed} removed.`,
);
