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
const TAG_RE = /^v(\d+)\.(\d+)\.(\d+)-mvp\.(\d+)$/;
// v0.1.0-mvp.N has shipped with versionCode 160 + N since mvp.8 (168).
const VERSION_CODE_BASE = 160;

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

/** The next tag in the repo's scheme: v0.1.0-mvp.14 -> v0.1.0-mvp.15. */
function nextTag(lastTag) {
  const m = TAG_RE.exec(lastTag);
  if (!m) throw new Error(`last tag ${lastTag} does not match v1.2.3-mvp.N`);
  return `v${m[1]}.${m[2]}.${m[3]}-mvp.${Number(m[4]) + 1}`;
}

/** versionCode and versionName for a tag; always higher than the tag before it. */
function versionFor(tag) {
  const m = TAG_RE.exec(tag);
  if (!m) throw new Error(`tag ${tag} does not match v1.2.3-mvp.N`);
  return {code: VERSION_CODE_BASE + Number(m[4]), name: tag.slice(1)};
}

/**
 * Decide whether tonight's run releases.
 * @param {object} s
 * @param {Date} s.now                 when the run started
 * @param {string} s.lastTag           newest release tag
 * @param {number} s.commitsSinceLast  commits on main after lastTag
 * @param {string[]} s.releaseTimes    created_at of recent releases (ISO)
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
  // time; the one that lands on 23:00 Dallas skips. Late starts up to 02:59
  // still count as tonight's run.
  if (!manual && hour > 2) {
    return {
      release: false,
      reason: `Dallas hour is ${hour}, not the 00:00 window`,
    };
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

/** Release notes grouped as New, Fixed and Changed from merged pull requests. */
function buildNotes(tag, prs) {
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
    'Install this update over your current preview to keep your chats and downloads.',
    '',
  );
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
    '[.[] | {tag: .tag_name, created: .created_at}]',
  ]);
  return JSON.parse(out).filter(r => TAG_RE.test(r.tag));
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
    const lastTag = list[0].tag;
    const commitsSinceLast = Number(
      sh('git', ['rev-list', '--count', `${lastTag}..HEAD`]),
    );
    const result = decide({
      now: new Date(),
      lastTag,
      commitsSinceLast,
      releaseTimes: list.map(r => r.created),
      manual: process.env.NIGHTLY_MANUAL === 'true',
    });
    console.log(`release=${result.release}`);
    console.log(`tag=${result.tag || ''}`);
    console.log(`last=${lastTag}`);
    console.log(`reason=${result.reason}`);
  } else if (cmd === 'notes') {
    const [fromTag, toSha, outFile] = rest;
    fs.writeFileSync(
      outFile,
      buildNotes(rest[3] || 'release', mergedPrs(fromTag, toSha)),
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
  decide,
  plainTitle,
  buildNotes,
};
