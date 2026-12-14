#!/usr/bin/env node
/**
 * upstream-diff.js — lists upstream commits the fork has not picked yet.
 *
 * Each commit on `upstream/main` (or the ref given as the 1st argument)
 * that is not in HEAD is tagged:
 *   - `native`: it touches native code or the native toolchain (android/,
 *     ios/, patches/, the llama.rn version, device rules). These wait for
 *     the Galaxy S25 gates before they are picked.
 *   - `js`: everything else. These are cheap to pick.
 *
 * A commit counts as picked when HEAD's history has a
 * "(cherry picked from commit <sha>)" trailer for it, when NOTICE.md lists
 * its short SHA, or when `git cherry` finds the same patch in HEAD.
 *
 * Prints a Markdown table to stdout. Run via scripts/upstream-diff.sh.
 */
const {execFileSync} = require('child_process');
const fs = require('fs');
const path = require('path');

const NATIVE_PREFIXES = [
  'android/',
  'ios/',
  'patches/',
  'src/services/deviceRules/',
];

/**
 * Classifies 1 commit from its changed files and its package.json diff.
 * @param {string[]} files changed paths, relative to the repo root
 * @param {string} [packageJsonDiff] the commit's `git show` of package.json
 * @returns {'native'|'js'}
 */
function classify(files, packageJsonDiff = '') {
  if (files.some(f => NATIVE_PREFIXES.some(p => f.startsWith(p)))) {
    return 'native';
  }
  if (/^[+-]\s*"llama\.rn"\s*:/m.test(packageJsonDiff)) {
    return 'native';
  }
  return 'js';
}

/** Full or short SHAs named by cherry-pick trailers in a git log body. */
function pickedFromTrailers(log) {
  const shas = new Set();
  for (const m of log.matchAll(/cherry picked from commit ([0-9a-f]{7,40})/g)) {
    shas.add(m[1]);
  }
  return shas;
}

/** Short SHAs in backticks in NOTICE.md's upstream table. */
function pickedFromNotice(text) {
  const shas = new Set();
  for (const m of text.matchAll(/`([0-9a-f]{7,40})`/g)) {
    shas.add(m[1]);
  }
  return shas;
}

/** True when `sha` matches any full or short SHA in `picked`. */
function isPicked(sha, picked) {
  for (const p of picked) {
    if (sha.startsWith(p) || p.startsWith(sha)) {
      return true;
    }
  }
  return false;
}

const escapeCell = s => String(s).replace(/\|/g, '\\|');

/** Renders rows {sha, date, kind, subject} as a Markdown table. */
function toTable(rows) {
  if (rows.length === 0) {
    return 'No upstream commits left to pick.\n';
  }
  const lines = [
    '| Commit | Date | Kind | Subject |',
    '|---|---|---|---|',
    ...rows.map(
      r =>
        `| \`${r.sha.slice(0, 8)}\` | ${r.date} | ${r.kind} | ${escapeCell(r.subject)} |`,
    ),
  ];
  const native = rows.filter(r => r.kind === 'native').length;
  lines.push(
    '',
    `${rows.length} commits: ${native} native, ${rows.length - native} js.`,
  );
  return lines.join('\n') + '\n';
}

function git(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    maxBuffer: 64 * 1024 * 1024,
  });
}

function main(argv) {
  const ref = argv[2] || 'upstream/main';
  const cwd = process.cwd();
  const noticePath = path.join(cwd, 'NOTICE.md');
  const picked = new Set([
    ...pickedFromTrailers(git(['log', '--format=%B', 'HEAD'], cwd)),
    ...(fs.existsSync(noticePath)
      ? pickedFromNotice(fs.readFileSync(noticePath, 'utf-8'))
      : []),
  ]);
  // `git cherry HEAD <ref>`: "-" marks a commit whose patch HEAD already has.
  for (const line of git(['cherry', 'HEAD', ref], cwd).split('\n')) {
    if (line.startsWith('- ')) {
      picked.add(line.slice(2).trim());
    }
  }
  const log = git(
    [
      'log',
      '--reverse',
      '--no-merges',
      '--format=%H%x09%as%x09%s',
      `HEAD..${ref}`,
    ],
    cwd,
  );
  const rows = [];
  for (const line of log.split('\n').filter(Boolean)) {
    const [sha, date, ...rest] = line.split('\t');
    if (isPicked(sha, picked)) {
      continue;
    }
    const files = git(['show', '--name-only', '--format=', sha], cwd)
      .split('\n')
      .filter(Boolean);
    const pkgDiff = files.includes('package.json')
      ? git(['show', '--format=', sha, '--', 'package.json'], cwd)
      : '';
    rows.push({
      sha,
      date,
      kind: classify(files, pkgDiff),
      subject: rest.join('\t'),
    });
  }
  process.stdout.write(toTable(rows));
}

if (require.main === module) {
  main(process.argv);
}

module.exports = {
  classify,
  pickedFromTrailers,
  pickedFromNotice,
  isPicked,
  toTable,
};
