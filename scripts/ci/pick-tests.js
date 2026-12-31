#!/usr/bin/env node
// Picks the unit tests a change can reach. The "Unit tests" step of ci.yml runs
// this on pull requests; nightly-tests.yml runs every test each night.
//
// A test is picked when
//   1. Jest finds the changed file among its imports, also through other files
//      (jest --findRelatedTests). A module that jest/setup.ts replaces with a
//      mock ends the way there, see mocked-modules.js, or
//   2. it reads files from the disk, which no import shows, and it names the
//      changed file, or lists folders and names 1 that holds the changed file.
//      A script it starts counts as part of it. A test that lists every tracked
//      file runs for each change.
// Every test runs when a file changed that all of them depend on (SHARED), when
// a file was deleted, and when the base commit cannot be read.
//
// Almost every screen loads the app texts (EN_TEXTS). When a change only adds
// texts, no test can depend on them yet, so rule 1 is left out for that file:
// the tests of the locales and the tests that name it run instead.
//
// Usage: node scripts/ci/pick-tests.js --base <ref> [--run | --text-only]
//   --base       the commit before the change; HEAD is the commit after it
//   (no option)  print the picked test files, 1 per line
//   --run        run them with Jest and add the coverage per folder to the
//                summary of the job
//   --text-only  print "yes" when only text files changed, else "no"
//
// Exit 0: done. With --run: the exit code of Jest. 2: the picker failed, so the
// check is red and not green without a test.

const {spawnSync} = require('child_process');
const fs = require('fs');
const {globsToMatcher} = require('jest-util');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const JEST = 'node_modules/jest/bin/jest.js';
const MOCKED = path.join(__dirname, 'mocked-modules.js');
// Jest keeps 1 processor free for a person at the machine. In CI nobody is.
const ALL_PROCESSORS = '--maxWorkers=100%';

// Files every test depends on: packages and their patches, the settings of Jest,
// Babel and TypeScript, the shared test helpers and mocks, the workflows and
// this script with its helper.
const SHARED = [
  /^\.github\/(?:workflows|actions)\//,
  /^(?:package\.json|yarn\.lock|\.nvmrc|\.npmrc|\.yarnrc)$/,
  /^patches\//,
  /^scripts\/postinstall\.sh$/,
  /^(?:jest|babel)\.config\.js$/,
  /^tsconfig\.json$/,
  /^jest\/(?!__tests__\/)/,
  /^__mocks__\//,
  /^scripts\/ci\/(?:pick-tests|mocked-modules)\.js$/,
];

const EN_TEXTS = 'src/locales/en.json';
const LOCALE_TESTS = 'src/locales/__tests__/';

// This script, its helper and their test. The test needs no other rule: all it
// reads is in SHARED.
const PICKER = /^scripts\/(?:ci|__tests__)\/(?:pick-tests|mocked-modules)\./;

const TEXT = /\.(?:md|txt)$|^LICENSE$/;

// Code that reads files or starts programs with Node, or loads a module whose
// path it builds.
const READS_DISK =
  /(?:require\(|from )['"](?:node:)?(?:fs|fs\/promises|child_process)['"]|require\(`/;
// Code that finds its files by itself, so their names are not in its text: it
// lists a folder, or puts a name together, as in `${name}.yml`.
const LISTS_FOLDERS =
  /readdir|ls-files|git grep|\bglob(?:Sync)?\(|['"](?:fast-|tiny)?glob(?:by)?['"]|\$\{[\w.]+\}\.[a-z]/;
// Of these, the code that lists every tracked file, so any change can reach it.
const LISTS_ALL = /ls-files|git grep/;

// Of these, the code that can meet a text file: it lists every tracked file or
// says the ending.
const LISTS_TEXT = /ls-files|git grep|\.(?:md|txt)\b/;

function git(root, ...args) {
  const r = spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) {
    throw new Error(`git ${args[0]}: ${(r.stderr || '').trim()}`);
  }
  return r.stdout;
}

// The changed files as [{status, file}], or null when the base cannot be read.
// A renamed file is a deleted file plus an added one.
function changedFiles(root, base) {
  let out;
  try {
    git(root, 'rev-parse', '--verify', '--quiet', `${base}^{commit}`);
    out = git(
      root,
      'diff',
      '--no-renames',
      '--name-status',
      '-z',
      base,
      'HEAD',
    );
  } catch {
    return null;
  }
  const parts = out.split('\0');
  const files = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    files.push({status: parts[i][0], file: parts[i + 1]});
  }
  return files;
}

// Why every test must run, or null.
function reasonForAll(changed) {
  if (!changed) {
    return 'the base commit cannot be read';
  }
  if (changed.length === 0) {
    return 'no changed file was found';
  }
  const deleted = changed.find(c => c.status === 'D');
  if (deleted) {
    return `${deleted.file} was deleted`;
  }
  const shared = changed.find(c => SHARED.some(rule => rule.test(c.file)));
  return shared ? `every test depends on ${shared.file}` : null;
}

// The code and scripts that read files from the disk: [{file, text}].
function diskReaders(root) {
  return git(root, 'ls-files', '-z')
    .split('\0')
    .filter(f => /\.(?:[jt]sx?|sh)$/.test(f) && !f.startsWith('e2e/'))
    .filter(f => !PICKER.test(f))
    .filter(f => fs.existsSync(path.join(root, f)))
    .map(file => ({
      file,
      text: fs.readFileSync(path.join(root, file), 'utf8'),
    }))
    .filter(({file, text}) => file.endsWith('.sh') || READS_DISK.test(text));
}

// A module that code loads by its full name. Rule 1 follows it.
const LOADS_MODULE =
  /(?:\bfrom\s*|\b(?:require|import|mock|requireActual)\(\s*)(?:'[^'\n]*'|"[^"\n]*")/g;

// The paths a reader names, from the root: its own folder, each piece of text in
// quotes up to the 1st `${` but no import, and each path put together from __dirname.
function pathsIn({file, text}) {
  const own = path.posix.dirname(file);
  const named = [];
  const code = text.replace(LOADS_MODULE, '');
  for (const [, , quoted] of code.matchAll(/(['"`])((?:(?!\1)[^\\\n])*)\1/g)) {
    // '..' alone is a step of a longer path, which the next loop reads.
    if (!/^[./]*$/.test(quoted)) {
      const start = quoted.split('${')[0];
      named.push(/^\.\.?\//.test(start) ? path.posix.join(own, start) : start);
    }
  }
  for (const [, steps] of text.matchAll(
    /__dirname((?:\s*,\s*(?:'[^'\n]*'|"[^"\n]*"))*)/g,
  )) {
    const parts = [...steps.matchAll(/'([^'\n]*)'|"([^"\n]*)"/g)];
    named.push(path.posix.join(own, ...parts.map(m => m[1] ?? m[2])));
  }
  // The root holds every file, so its name alone says nothing. A folder of the
  // app stands for the whole app.
  const paths = named
    .map(name => path.posix.normalize(name).replace(/\/$/, ''))
    .filter(name => name !== '.')
    .map(name => (name.startsWith('src/') ? 'src' : name));
  return new Set([own, ...paths]);
}

// The folders that hold a file, up to the root, which is '.'.
function foldersOf(file) {
  const folder = path.posix.dirname(file);
  return folder === '.' ? ['.'] : [folder, ...foldersOf(folder)];
}

// The found readers and those that name 1 of them or 1 of the files, because
// they read or start it.
function withStarters(files, found, readers) {
  const all = new Set(found);
  const queue = [...files, ...all];
  while (queue.length) {
    const name = path.posix.basename(queue.pop());
    for (const r of readers) {
      if (!all.has(r.file) && r.text.includes(name)) {
        all.add(r.file);
        queue.push(r.file);
      }
    }
  }
  return [...all];
}

// The readers that run for each change: those that list every tracked file.
function alwaysRead(readers) {
  const found = readers.filter(r => LISTS_ALL.test(r.text)).map(r => r.file);
  return withStarters([], found, readers);
}

// The readers that can read 1 of the files: those that name it, those that list
// every tracked file or a folder that holds it, and those that name such a
// reader because they start it.
function readersOf(files, readers) {
  const onlyText = files.every(f => TEXT.test(f));
  const folders = new Set(files.flatMap(foldersOf));
  // Any reader can list the root without a name for it.
  const inRoot = files.some(f => !f.includes('/'));
  const names = r => [...pathsIn(r)].some(name => folders.has(name));
  const canList = r =>
    inRoot ||
    LISTS_ALL.test(r.text) ||
    names(r) ||
    readers.some(s => r.text.includes(path.posix.basename(s.file)) && names(s));
  const found = readers
    .filter(r => LISTS_FOLDERS.test(r.text))
    .filter(r => !onlyText || LISTS_TEXT.test(r.text))
    .filter(canList)
    .map(r => r.file);
  return withStarters(files, found, readers);
}

// How many texts `now` has that `before` does not, or null when a text of
// `before` was changed or removed.
function countAdded(before, now) {
  const isGroup = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (before === undefined) {
    return isGroup(now)
      ? Object.values(now).reduce((n, v) => n + countAdded(undefined, v), 0)
      : 1;
  }
  if (!isGroup(before) || !isGroup(now)) {
    return JSON.stringify(before) === JSON.stringify(now) ? 0 : null;
  }
  let added = 0;
  for (const key of new Set([...Object.keys(before), ...Object.keys(now)])) {
    // A removed key has no value in `now`, which differs from every old one.
    const n = countAdded(before[key], now[key]);
    if (n === null) {
      return null;
    }
    added += n;
  }
  return added;
}

// How many app texts the change adds. 0 when it does not touch them, does
// anything else to them, or when 1 of the 2 versions cannot be read.
function addedTexts(root, base, files) {
  if (!files.includes(EN_TEXTS)) {
    return 0;
  }
  try {
    const [before, now] = [base, 'HEAD'].map(ref =>
      JSON.parse(git(root, 'show', `${ref}:${EN_TEXTS}`)),
    );
    return countAdded(before, now) ?? 0;
  } catch {
    return 0;
  }
}

// The tests that can notice a new app text: those of the locales and those that
// name the file.
function textTests(root, every) {
  const name = path.posix.basename(EN_TEXTS);
  return every.filter(
    f =>
      f.startsWith(LOCALE_TESTS) ||
      (!PICKER.test(f) &&
        fs.readFileSync(path.join(root, f), 'utf8').includes(name)),
  );
}

// The test files Jest finds, relative to the root.
function listTests(root, args = []) {
  const r = spawnSync(
    process.execPath,
    [JEST, '--listTests', '--json', '--coverage=false', ...args],
    {cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024},
  );
  if (r.status !== 0) {
    throw new Error(
      `jest --listTests: ${r.error?.message || r.stderr || `exit ${r.status}`}`,
    );
  }
  return JSON.parse(r.stdout)
    .map(file => path.relative(root, file).replace(/\\/g, '/'))
    .sort();
}

// Of these tests, those that reach 1 of the files without the modules the setup
// of Jest replaces.
function withoutMocked(root, tests, files) {
  const r = spawnSync(process.execPath, [MOCKED], {
    cwd: root,
    encoding: 'utf8',
    input: JSON.stringify({tests, files}),
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) {
    throw new Error(
      `mocked-modules: ${r.error?.message || r.stderr || `exit ${r.status}`}`,
    );
  }
  return JSON.parse(r.stdout);
}

// {tests, total, all, added, always, files}: the picked test files, how many there are
// in total, why all of them are picked (null when they are not), how many app
// texts were added when that is all that happened to them (else 0), which picked
// tests run for each change because they list every tracked file, and the changed
// files (none when all tests run).
function pick(root, base) {
  const changed = changedFiles(root, base);
  const every = listTests(root);
  if (every.length === 0) {
    throw new Error('Jest found no test file at all');
  }
  const all = reasonForAll(changed);
  if (all) {
    return {
      tests: every,
      total: every.length,
      all,
      added: 0,
      always: [],
      files: [],
    };
  }
  const files = changed.map(c => c.file);
  const added = addedTexts(root, base, files);
  const readers = diskReaders(root);
  const targets = [
    ...(added
      ? [...files.filter(f => f !== EN_TEXTS), ...textTests(root, every)]
      : files),
    ...readersOf(files, readers),
  ];
  const tests = withoutMocked(
    root,
    listTests(root, ['--findRelatedTests', ...targets]),
    targets,
  );
  const missed = files.filter(f => every.includes(f) && !tests.includes(f));
  if (missed.length) {
    throw new Error(`Jest left out the changed test ${missed.join(', ')}`);
  }
  const always = alwaysRead(readers).filter(f => tests.includes(f));
  return {tests, total: every.length, all: null, added, always, files};
}

// Of the changed files, those whose coverage jest.config.js counts.
function measuredFiles(root, {files, tests}) {
  const {collectCoverageFrom = []} = require(path.join(root, 'jest.config.js'));
  const counts = globsToMatcher(collectCoverageFrom);
  return files.filter(f => counts(f) && !tests.includes(f));
}

// The coverage per folder as a Markdown table, or '' when nothing was measured.
// `counted` is what Jest's json-summary reporter writes: {total, [file]: counts}.
function coverageTable(root, counted, all) {
  const KINDS = ['lines', 'branches', 'functions'];
  const folders = {};
  for (const [file, counts] of Object.entries(counted)) {
    if (file === 'total') {
      continue;
    }
    // src/services/rag/index/a.ts counts for src/services/rag.
    const folder = path
      .relative(root, path.dirname(file))
      .split(path.sep)
      .slice(0, 3)
      .join('/');
    folders[folder] ??= KINDS.map(() => ({covered: 0, total: 0}));
    KINDS.forEach((kind, i) => {
      folders[folder][i].covered += counts[kind].covered;
      folders[folder][i].total += counts[kind].total;
    });
  }
  const names = Object.keys(folders).sort();
  if (names.length === 0) {
    return '';
  }
  // Rounded down, so that 100% means all of it.
  const cell = ({covered, total}) =>
    total
      ? `${Math.floor((covered / total) * 100)}% (${covered} of ${total})`
      : 'none';
  return [
    all
      ? 'Coverage of the app per folder:'
      : 'Coverage of the changed app files per folder, by the tests above:',
    '',
    '| Folder | Lines | Branches | Functions |',
    '|---|---|---|---|',
    ...names.map(f => `| \`${f}\` | ${folders[f].map(cell).join(' | ')} |`),
  ].join('\n');
}

// Prints to stderr, as stdout is for the list of tests, and to the job summary.
function report(text) {
  console.error(text);
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  }
}

function runJest(picked) {
  const {tests, all} = picked;
  const measured = measuredFiles(ROOT, picked);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-'));
  const summary = ['--coverageReporters=json-summary'];
  let coverage = ['--coverage=false'];
  if (all) {
    // jest.config.js decides if and what a full run measures.
    coverage = ['--coverageReporters=text', ...summary];
  } else if (measured.length) {
    // The coverage minimum in jest.config.js is for the full run; a part of the
    // tests always misses it.
    coverage = [
      '--coverage',
      '--coverageThreshold={}',
      ...summary,
      ...measured.map(f => `--collectCoverageFrom=${f}`),
    ];
  }
  try {
    const r = spawnSync(
      process.execPath,
      [
        JEST,
        '--silent',
        ALL_PROCESSORS,
        `--coverageDirectory=${folder}`,
        ...coverage,
        ...(all ? [] : ['--runTestsByPath', ...tests]),
      ],
      {cwd: ROOT, stdio: 'inherit'},
    );
    const file = path.join(folder, 'coverage-summary.json');
    // Missing when nothing was measured or Jest stopped early.
    if (fs.existsSync(file)) {
      const table = coverageTable(
        ROOT,
        JSON.parse(fs.readFileSync(file, 'utf8')),
        all,
      );
      if (table) {
        report(`\n${table}`);
      }
    }
    return typeof r.status === 'number' ? r.status : 1;
  } finally {
    fs.rmSync(folder, {recursive: true, force: true});
  }
}

function parseArgs(argv) {
  const opts = {mode: 'print'};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--base') {
      opts.base = argv[++i];
    } else if (argv[i] === '--run' || argv[i] === '--text-only') {
      opts.mode = argv[i].slice(2);
    } else {
      throw new Error(`unknown option ${argv[i]}`);
    }
  }
  if (!opts.base) {
    throw new Error('--base <ref> is required');
  }
  return opts;
}

function main(argv) {
  try {
    const {base, mode} = parseArgs(argv);
    if (mode === 'text-only') {
      const changed = changedFiles(ROOT, base);
      const only =
        !reasonForAll(changed) && changed.every(c => TEXT.test(c.file));
      console.log(only ? 'yes' : 'no');
      return 0;
    }
    const picked = pick(ROOT, base);
    const why = picked.all ? `, because ${picked.all}` : '';
    const texts = picked.added
      ? `, en.json: ${picked.added} ${picked.added === 1 ? 'text' : 'texts'} added, none changed`
      : '';
    // Named here, so that this list cannot grow unseen.
    const always = picked.always.length
      ? `\n\nThey list every file, so they run for each change: ${picked.always.join(', ')}`
      : '';
    const summary = `Unit tests: ${picked.tests.length} of ${picked.total} test files${why}${texts}${always}`;
    report(summary);
    if (mode === 'run') {
      return picked.tests.length ? runJest(picked) : 0;
    }
    picked.tests.forEach(test => console.log(test));
    return 0;
  } catch (e) {
    console.error(`pick-tests: ${e.message}`);
    return 2;
  }
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

module.exports = {countAdded, diskReaders, pick, readersOf, reasonForAll};
