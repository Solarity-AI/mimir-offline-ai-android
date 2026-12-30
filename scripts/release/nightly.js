#!/usr/bin/env node
/**
 * Nightly release decision and notes (#291).
 *
 * Rule: at most 1 release per Dallas calendar day, cut at 00:00 Dallas time,
 * only when main has commits since the last release tag.
 *
 * Commands (used by .github/workflows/nightly-release.yml and release.yml):
 *   node scripts/release/nightly.js decide   -> prints `release=true|false`, `tag=...`, `reason=...`
 *   node scripts/release/nightly.js notes <fromTag> <toSha> <outFile> <tag>
 *   node scripts/release/nightly.js version <tag>  -> prints `code=... name=...`
 */
const {execFileSync} = require('child_process');
const fs = require('fs');

const ZONE = 'America/Chicago';
const TAG_RE = /^v(\d+)\.(\d+)\.(\d+)$/;
// Tags up to v0.1.0-mvp.16; read as v0.1.N so the count goes on from there (#306).
const OLD_TAG_RE = /^v0\.1\.0-mvp\.(\d+)$/;
// v0.1.N ships with versionCode 160 + N, as v0.1.0-mvp.N did since mvp.8 (168).
const VERSION_CODE_BASE = 160;
// A new minor or major version starts this much higher, so the code never drops.
const CODES_PER_MINOR = 10000;

/** Dallas calendar date (YYYY-MM-DD) and hour for an instant. */
function dallasParts(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = type => parts.find(p => p.type === type).value;
  return {
    day: `${get('year')}-${get('month')}-${get('day')}`,
    hour: Number(get('hour')),
  };
}

/** [major, minor, patch] of a release tag, or null when it is not one. */
function parseTag(tag) {
  const old = OLD_TAG_RE.exec(tag);
  if (old) return [0, 1, Number(old[1])];
  const m = TAG_RE.exec(tag);
  return m && m.slice(1).map(Number);
}

/** The next tag: v0.1.17 -> v0.1.18, and v0.1.0-mvp.16 -> v0.1.17. */
function nextTag(lastTag) {
  const v = parseTag(lastTag);
  if (!v) throw new Error(`last tag ${lastTag} does not match v1.2.3`);
  return `v${v[0]}.${v[1]}.${v[2] + 1}`;
}

/** Android versionCode of [major, minor, patch]; grows with the version. */
function versionCode([major, minor, patch]) {
  return (
    (major * 100 + minor - 1) * CODES_PER_MINOR + VERSION_CODE_BASE + patch
  );
}

/** versionCode and versionName for a new release's tag. */
function versionFor(tag) {
  if (!TAG_RE.test(tag)) throw new Error(`tag ${tag} does not match v1.2.3`);
  return {code: versionCode(parseTag(tag)), name: tag.slice(1)};
}

/** The release with the highest version; GitHub does not list them in order. */
function newestRelease(list) {
  const code = r => versionCode(parseTag(r.tag));
  return list.reduce((a, b) => (code(b) > code(a) ? b : a));
}

/**
 * The release to go back to from `tag`: the newest one before it that phones
 * were offered and that has an APK (#590). Undefined when there is none.
 */
function previousApk(list, tag) {
  const code = t => versionCode(parseTag(t));
  const earlier = list.filter(
    r => !r.prerelease && r.apk && code(r.tag) < code(tag),
  );
  return earlier.length ? newestRelease(earlier) : undefined;
}

/**
 * Decide whether tonight's run releases.
 * @param {object} s
 * @param {Date} s.now                 when the run started
 * @param {string} s.lastTag           newest release tag
 * @param {number} s.commitsSinceLast  commits on main after lastTag
 * @param {string[]} s.releaseTimes    published_at of recent releases (ISO)
 * @param {boolean} s.manual           started by hand (skips the hour gate)
 */
function decide({
  now,
  lastTag,
  commitsSinceLast,
  releaseTimes,
  manual = false,
}) {
  const {day, hour} = dallasParts(now);
  // 2 UTC crons (05:00 and 06:00) cover 00:00 Dallas in summer and winter
  // time; the one that lands on 23:00 Dallas skips. GitHub can start a cron
  // hours late (08:46 on 2026-12-21): a late run still releases that day.
  if (!manual && hour === 23) {
    return {release: false, reason: 'Dallas hour is 23, before 00:00'};
  }
  if (releaseTimes.some(t => dallasParts(new Date(t)).day === day)) {
    return {
      release: false,
      reason: `a release already exists for Dallas day ${day}`,
    };
  }
  if (commitsSinceLast < 1) {
    return {release: false, reason: `main has no commits since ${lastTag}`};
  }
  return {
    release: true,
    tag: nextTag(lastTag),
    reason: `${commitsSinceLast} commit(s) on main since ${lastTag}`,
  };
}

const GROUPS = [
  ['New', /^feat/i],
  ['Fixed', /^fix/i],
];

/** Plain-words title: drops the `type(scope):` prefix and issue numbers. */
function plainTitle(title) {
  const t = title
    .replace(/^\w+(\([^)]*\))?!?:\s*/, '')
    .replace(/\s*\(#\d+\)/g, '')
    .trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * Release notes grouped as New, Fixed and Changed from merged pull requests,
 * with a link to the `previous` release's APK when there is one.
 */
function buildNotes(tag, prs, previous) {
  const groups = {New: [], Fixed: [], Changed: []};
  for (const pr of prs) {
    const hit = GROUPS.find(([, re]) => re.test(pr.title));
    groups[hit ? hit[0] : 'Changed'].push(
      `- ${plainTitle(pr.title)} (#${pr.number})`,
    );
  }
  const lines = [`# Mimir · Offline AI ${tag}`, ''];
  for (const [name, items] of Object.entries(groups)) {
    if (items.length) lines.push(`## ${name}`, '', ...items, '');
  }
  if (!prs.length)
    lines.push('Maintenance build with no merged pull requests.', '');
  lines.push(
    'Install this update over your current version to keep your chats and downloads.',
    '',
  );
  if (previous) {
    // Android refuses a lower versionCode over a higher one, so the way back
    // is an uninstall, and that removes the chats.
    lines.push(
      '## Go back to the previous version',
      '',
      `If this version does not work for you, download [Mimir ${previous.tag}](${previous.apk}).`,
      '',
      'Android does not install an older version over a newer one. Uninstall Mimir first. **This deletes your chats and settings on the phone.**',
      '',
    );
  }
  return lines.join('\n');
}

// ---- GitHub plumbing (not unit-tested; thin wrappers around gh/git) ----

const sh = (cmd, args) => execFileSync(cmd, args, {encoding: 'utf8'}).trim();
const repo = () => process.env.GITHUB_REPOSITORY;

function releases() {
  const out = sh('gh', [
    'api',
    `repos/${repo()}/releases?per_page=30`,
    '--jq',
    // published_at, not created_at: that one is the commit's date.
    '[.[] | select(.draft | not) | {tag: .tag_name, published: .published_at, prerelease, apk: ([.assets[] | select(.name | endswith(".apk")) | .browser_download_url] | first)}]',
  ]);
  return JSON.parse(out).filter(r => parseTag(r.tag));
}

function mergedPrs(fromTag, toSha) {
  const shas = sh('git', ['log', '--format=%H', `${fromTag}..${toSha}`])
    .split('\n')
    .filter(Boolean);
  const seen = new Map();
  for (const sha of shas) {
    const out = sh('gh', [
      'api',
      `repos/${repo()}/commits/${sha}/pulls`,
      '--jq',
      '[.[] | select(.merged_at) | {number, title}]',
    ]);
    for (const pr of JSON.parse(out)) seen.set(pr.number, pr);
  }
  return [...seen.values()].sort((a, b) => a.number - b.number);
}

function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === 'decide') {
    const list = releases();
    if (!list.length) throw new Error('no earlier release tag found');
    const lastTag = newestRelease(list).tag;
    const commitsSinceLast = Number(
      sh('git', ['rev-list', '--count', `${lastTag}..HEAD`]),
    );
    const result = decide({
      now: new Date(),
      lastTag,
      commitsSinceLast,
      releaseTimes: list.map(r => r.published),
      manual: process.env.NIGHTLY_MANUAL === 'true',
    });
    console.log(`release=${result.release}`);
    console.log(`tag=${result.tag || ''}`);
    console.log(`last=${lastTag}`);
    console.log(`reason=${result.reason}`);
  } else if (cmd === 'notes') {
    const [fromTag, toSha, outFile, tag] = rest;
    fs.writeFileSync(
      outFile,
      buildNotes(tag, mergedPrs(fromTag, toSha), previousApk(releases(), tag)),
    );
  } else if (cmd === 'version') {
    const v = versionFor(rest[0]);
    console.log(`code=${v.code}`);
    console.log(`name=${v.name}`);
  } else {
    throw new Error(`unknown command ${cmd}`);
  }
}

if (require.main === module) {
  main(process.argv.slice(2));
}

module.exports = {
  dallasParts,
  nextTag,
  versionFor,
  newestRelease,
  previousApk,
  decide,
  plainTitle,
  buildNotes,
};
