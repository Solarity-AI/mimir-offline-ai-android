#!/usr/bin/env node
/**
 * Downloads per release, as a Markdown chart (#716).
 *
 * GitHub counts each download of a release file and keeps the total for as
 * long as the release exists. So every run shows the whole history and nothing
 * has to be stored between runs.
 *
 * Usage: node scripts/release/downloads.js
 * Needs the GitHub CLI (gh), signed in. It reads the repository of the current
 * folder, or the one in GITHUB_REPOSITORY.
 */
const {execFileSync} = require('child_process');

const PAGE_SIZE = 100;
const BAR_WIDTH = 30;

/**
 * Published releases with an APK, newest first: [{tag, day, downloads}].
 * Only the APK counts; the checksum file beside it is not an install.
 * @param {object[]} releases  releases as the GitHub API returns them
 */
function countDownloads(releases) {
  return releases
    .filter(r => !r.draft)
    .map(r => ({...r, apks: r.assets.filter(a => a.name.endsWith('.apk'))}))
    .filter(r => r.apks.length)
    .sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at))
    .map(r => ({
      tag: r.tag_name,
      day: r.published_at.slice(0, 10),
      downloads: r.apks.reduce((sum, a) => sum + a.download_count, 0),
    }));
}

/** A bar next to the largest count; any download at all shows 1 block. */
function bar(downloads, most) {
  if (!downloads) return '';
  return '█'.repeat(Math.max(1, Math.round((downloads / most) * BAR_WIDTH)));
}

/** The chart: 1 row per release and the total below it. */
function toChart(rows) {
  if (!rows.length) return 'No published release has an APK.\n';
  const most = Math.max(...rows.map(r => r.downloads));
  const total = rows.reduce((sum, r) => sum + r.downloads, 0);
  return [
    '| Release | Published (UTC) | APK downloads | |',
    '|---|---|---:|---|',
    ...rows.map(
      r =>
        `| ${r.tag} | ${r.day} | ${r.downloads} | ${bar(r.downloads, most)} |`,
    ),
    '',
    `Total: ${total} APK downloads of ${rows.length} releases.`,
    '',
  ].join('\n');
}

/** Every release; `read(n)` returns page n, and a short page is the last. */
function allReleases(read) {
  const all = [];
  for (let page = 1; ; page++) {
    const releases = read(page);
    all.push(...releases);
    if (releases.length < PAGE_SIZE) return all;
  }
}

function readPage(page) {
  // gh fills in {owner}/{repo} from the current folder.
  const repo = process.env.GITHUB_REPOSITORY || '{owner}/{repo}';
  const url = `repos/${repo}/releases?per_page=${PAGE_SIZE}&page=${page}`;
  return JSON.parse(
    execFileSync('gh', ['api', url], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    }),
  );
}

if (require.main === module) {
  process.stdout.write(toChart(countDownloads(allReleases(readPage))));
}

module.exports = {allReleases, countDownloads, toChart};
