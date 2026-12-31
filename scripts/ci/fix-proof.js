#!/usr/bin/env node
// Fix proof: the new test of a pull request fails on the old code and passes
// on the new code. The "Fix proof" workflow runs this on pull requests.
//
// It runs the test files the pull request adds or changes twice:
//   1. on the pull request head, where all of them must pass;
//   2. on the merge base, with only the test files taken from the head, where
//      at least 1 must fail.
// A test that passes on the old code too proves nothing about the change.
//
// Usage: node scripts/ci/fix-proof.js --base <ref> [--head <ref>]
//          [--branch <name>] [--body-file <file>] [--enforce]
//   --base       the branch the pull request merges into (its merge base with
//                the head is the old code)
//   --head       the tested commit (default HEAD, which must be checked out)
//   --branch     the branch of the pull request (default: the one checked out).
//                Only a bug fix must have a test; any other change is checked
//                when it changes code and a test
//   --body-file  the pull request text; a line "No regression test: <reason>"
//                skips the proof
//   --enforce    exit 1 when the proof is missing; without it only report
//
// Before the proof it refuses commits whose author or committer email is not a
// noreply address (check-author-emails.js). It is here because this check has
// the history of the pull request; no exemption skips it.
//
// The old side runs in a temporary git worktree that shares the head's
// node_modules, so a change of dependencies is judged with the new ones.
// Writes a Markdown verdict to $GITHUB_STEP_SUMMARY when set. Exit 0: proved,
// exempt or report only. 1: no proof with --enforce. 2: usage or git error.
//
// Another repository of the organization runs the same check on its bug fixes.
// Specific to this one are the part "This repository's tests" and that every
// pull request is checked, because features here come with tests too.

const {spawnSync} = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const jestConfig = require('../../jest.config.js');
const {HELP, badCommits} = require('./check-author-emails');

// ---- This repository's tests ----

// A file that holds tests. The Kotlin tests are here so that the verdict can
// name the ones it does not run.
const TEST_FILE =
  /\.(?:test|spec)\.[jt]sx?$|^android\/(?:.+\/)?src\/test\/.+Test\.kt$/;

// The files jest.config.js loads around every test: the setup files, the
// resolver and the mocks of native modules. They are the mocked phone, so a fix
// there is a fix and not a test: the old side keeps its own copy.
const JEST_ENVIRONMENT = new Set(
  [
    ...jestConfig.setupFiles,
    ...jestConfig.setupFilesAfterEnv,
    jestConfig.resolver,
    ...Object.values(jestConfig.moduleNameMapper).flat(),
  ].map(file => file.replace(/^(?:<rootDir>|\.)\//, '')),
);

// The files the old side takes from the pull request: tests, their helpers and
// their fixtures.
function isTestSide(file) {
  if (JEST_ENVIRONMENT.has(file)) {
    return false;
  }
  return (
    TEST_FILE.test(file) ||
    /(^|\/)(tests?|__tests__|__mocks__|fixtures|jest)\//.test(file)
  );
}

// How to run 1 test file with Node: { cwd, args, pkg }. pkg is the folder whose
// node_modules it needs. Null for a test this check cannot run: a Kotlin test
// needs Gradle and the Android SDK, a spec in e2e/ needs a phone.
function runnerFor(file) {
  if (/^e2e\/.+\.test\.ts$/.test(file)) {
    return {
      cwd: 'e2e',
      args: ['node_modules/tsx/dist/cli.mjs', file.slice('e2e/'.length)],
      pkg: 'e2e',
    };
  }
  if (file.startsWith('e2e/') || !/\.(?:test|spec)\.[jt]sx?$/.test(file)) {
    return null;
  }
  return {
    cwd: '.',
    args: [
      'node_modules/jest/bin/jest.js',
      '--ci',
      // The coverage threshold is for the full run; a single file misses it.
      '--coverage=false',
      '--runTestsByPath',
      file,
    ],
    pkg: '.',
  };
}

// ---- The check ----

// A bug fix by its branch name: fix/<issue>-<slug>, or feat/<issue>-bug-<slug>
// from an issue titled "Bug - ...".
function isBugFix(branch) {
  return /^fix\/|^feat\/.*-bug-/.test(branch);
}

// The reason in a line "No regression test: <reason>", or null. It must say
// something: 8 characters or more, and not the placeholder or a row of dots.
function exemption(body) {
  const m = /^\s*No regression test:\s*(\S.{7,})$/im.exec(body || '');
  if (!m) {
    return null;
  }
  const reason = m[1].trim();
  if (/^<[^<>]*>$/.test(reason) || !/[\p{L}\p{N}]{2}/u.test(reason)) {
    return null;
  }
  return reason;
}

// How 1 test run ended: 'pass', 'fail' (the tests ran and at least 1 failed) or
// 'error' (it hit the time limit, was killed or never started, so it says
// nothing about the tests).
function runStatus(r) {
  if (r.status === 0) {
    return 'pass';
  }
  return r.error || r.signal || typeof r.status !== 'number' ? 'error' : 'fail';
}

// The verdict from the results of each file: [{ file, head, base }], where head
// and base are a runStatus.
function verdict({
  results,
  exempt,
  skipped = [],
  needsTest = true,
  onlyTests = false,
}) {
  if (exempt) {
    return {
      ok: true,
      kind: 'exempt',
      text: `Skipped: the pull request says "No regression test: ${exempt}".`,
    };
  }
  if (results.length === 0) {
    const why = skipped.length
      ? ` (${skipped.length} changed test file(s) this check cannot run: ${skipped.join(', ')})`
      : '';
    if (!needsTest) {
      return {
        ok: true,
        kind: 'nothing-to-prove',
        text: onlyTests
          ? 'Nothing to prove: only tests and their helpers changed, no code.'
          : `Nothing to prove: this is no bug fix, and it adds or changes no test file this check can run${why}.`,
      };
    }
    return {
      ok: false,
      kind: 'no-test',
      text: `No proof: the pull request adds or changes no test file this check can run${why}. Add a regression test that fails without the fix, or a line "No regression test: <reason>" in the pull request text.`,
    };
  }
  const list = rows => rows.map(r => r.file).join(', ');
  const redOnHead = results.filter(r => r.head !== 'pass');
  if (redOnHead.length) {
    return {
      ok: false,
      kind: 'red-on-head',
      text: `No proof: ${list(redOnHead)} fail(s) on the new code.`,
    };
  }
  const proving = results.filter(r => r.base === 'fail');
  if (proving.length) {
    return {
      ok: true,
      kind: 'proved',
      text: `Proved: ${list(proving)} fail(s) on the old code and pass(es) on the new code.`,
    };
  }
  const unfinished = results.filter(r => r.base === 'error');
  if (unfinished.length) {
    return {
      ok: false,
      kind: 'base-error',
      text: `No proof: ${list(unfinished)} did not finish on the old code (the time limit, or a run that never started), so nothing shows a test that fails there. Run the check again.`,
    };
  }
  return {
    ok: false,
    kind: 'green-on-base',
    text: `No proof: every changed test passes on the old code too (${list(results)}). Add a test that fails there, or a line "No regression test: <reason>" in the pull request text.`,
  };
}

function git(args, cwd) {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) {
    throw new Error(`git ${args.join(' ')}: ${(r.stderr || '').trim()}`);
  }
  return r.stdout;
}

function runTest(root, file, limitMs) {
  const run = runnerFor(file);
  const started = Date.now();
  const r = spawnSync(process.execPath, run.args, {
    cwd: path.join(root, run.cwd),
    encoding: 'utf8',
    timeout: limitMs,
    maxBuffer: 64 * 1024 * 1024,
    // NODE_TEST_CONTEXT, set when this runs under node --test, makes a child
    // test run report to the parent and exit 0 even when a test fails.
    env: {
      ...process.env,
      CI: 'true',
      FORCE_COLOR: '0',
      NODE_TEST_CONTEXT: undefined,
    },
  });
  const tail = `${r.stdout || ''}${r.stderr || ''}`
    .trim()
    .split('\n')
    .slice(-15)
    .join('\n');
  return {
    status: runStatus(r),
    ms: Date.now() - started,
    tail: r.error ? `${r.error.message}\n${tail}` : tail,
  };
}

function parseArgs(argv) {
  const out = {head: 'HEAD', enforce: false};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--enforce') {
      out.enforce = true;
    } else if (['--base', '--head', '--branch', '--body-file'].includes(a)) {
      out[a.slice(2).replace('-file', 'File')] = argv[++i];
    } else {
      throw new Error(`unknown option ${a}`);
    }
  }
  if (!out.base) {
    throw new Error('--base <ref> is required');
  }
  return out;
}

// The files of `git diff --name-status -z` as { status, file }. Without -z git
// quotes a path with a non-ASCII letter, and the test in it would never run.
function changedFiles(out) {
  const parts = out.split('\0');
  const files = [];
  for (let i = 0; i + 1 < parts.length && parts[i]; i += 2) {
    files.push({status: parts[i][0], file: parts[i + 1]});
  }
  return files;
}

// Removes the temporary worktree, its node_modules links first: on Windows
// `git worktree remove --force` follows a linked folder and empties the real
// node_modules behind it.
function cleanupWorktree(
  root,
  tree,
  linked = [],
  remove = (cwd, dir) =>
    spawnSync('git', ['worktree', 'remove', '--force', dir], {cwd}),
) {
  for (const link of linked) {
    try {
      fs.unlinkSync(link);
    } catch {
      // The link may be gone already or never created.
    }
  }
  remove(root, tree);
  fs.rmSync(tree, {recursive: true, force: true});
}

function main(
  argv,
  {root = process.cwd(), log = console.log, limitMs = 5 * 60_000} = {},
) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    log(`fix-proof: ${e.message}`);
    return 2;
  }

  const report = (v, rows = []) => {
    const mark = v.ok ? '✅' : opts.enforce ? '❌' : '⚠';
    const lines = [`## Fix proof: ${mark} ${v.kind}`, '', v.text, ''];
    if (rows.length) {
      lines.push(
        '| Test file | Old code | New code |',
        '|---|---|---|',
        ...rows.map(r => `| \`${r.file}\` | ${r.base} | ${r.head} |`),
        '',
      );
    }
    log(lines.join('\n'));
    if (process.env.GITHUB_STEP_SUMMARY) {
      fs.appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `${lines.join('\n')}\n`,
      );
    }
    if (!v.ok) {
      log(`::${opts.enforce ? 'error' : 'warning'} title=Fix proof::${v.text}`);
    }
    return v.ok || !opts.enforce ? 0 : 1;
  };

  let refused;
  try {
    refused = badCommits(opts.base, opts.head, root);
  } catch (e) {
    log(`fix-proof: ${e.message}`);
    return 2;
  }
  if (refused.length) {
    const list = refused
      .map(c => `${c.sha.slice(0, 8)} (${c.roles.join(' and ')})`)
      .join(', ');
    const code = report({
      ok: false,
      kind: 'personal-email',
      text: `Commits without a noreply email: ${list}. This repository is public. ${HELP}, then write these commits again.`,
    });
    if (code !== 0) {
      return code;
    }
  }

  const exempt =
    opts.bodyFile && fs.existsSync(opts.bodyFile)
      ? exemption(fs.readFileSync(opts.bodyFile, 'utf8'))
      : null;
  if (exempt) {
    return report(verdict({results: [], exempt}));
  }

  let base, head, branch, changed;
  try {
    head = git(['rev-parse', opts.head], root).trim();
    base = git(['merge-base', opts.base, head], root).trim();
    branch = opts.branch || git(['branch', '--show-current'], root).trim();
    // --no-renames: a renamed test is a deleted file plus an added one, so both
    // sides are handled.
    changed = changedFiles(
      git(['diff', '--no-renames', '--name-status', '-z', base, head], root),
    );
  } catch (e) {
    log(`fix-proof: ${e.message}`);
    return 2;
  }

  const testSide = changed.filter(c => isTestSide(c.file));
  const candidates = testSide
    .filter(c => c.status !== 'D' && TEST_FILE.test(c.file))
    .map(c => c.file);
  const files = candidates.filter(f => runnerFor(f));
  const skipped = candidates.filter(f => !runnerFor(f));
  const needsTest = !branch || isBugFix(branch);
  // With only tests changed the old code is the new code, so none can fail on
  // it. A bug fix that changes no code still has to say why.
  const onlyTests = testSide.length === changed.length;
  if (files.length === 0 || (onlyTests && !needsTest)) {
    return report(
      verdict({results: [], exempt: null, skipped, needsTest, onlyTests}),
    );
  }

  log(
    `New code ${head.slice(0, 8)}, old code ${base.slice(0, 8)}: ${files.length} test file(s): ${files.join(', ')}`,
  );
  const results = files.map(file => ({
    file,
    headRun: runTest(root, file, limitMs),
  }));

  // The runner empties RUNNER_TEMP, so a cancelled run leaves no tree behind.
  const tree = fs.mkdtempSync(
    path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'fix-proof-'),
  );
  const linked = [];
  try {
    git(['worktree', 'add', '--detach', '--force', tree, base], root);
    for (const c of testSide) {
      const dest = path.join(tree, c.file);
      if (c.status === 'D') {
        fs.rmSync(dest, {force: true});
      } else {
        fs.mkdirSync(path.dirname(dest), {recursive: true});
        fs.cpSync(path.join(root, c.file), dest);
      }
    }
    // The root packages too: a test in e2e/ can import app code that needs them.
    for (const pkg of new Set(['.', ...files.map(f => runnerFor(f).pkg)])) {
      const from = path.join(root, pkg, 'node_modules');
      const to = path.join(tree, pkg, 'node_modules');
      if (fs.existsSync(from) && !fs.existsSync(to)) {
        fs.symlinkSync(from, to, 'junction');
        linked.push(to);
      }
    }
    for (const r of results) {
      r.baseRun = runTest(tree, r.file, limitMs);
    }
  } catch (e) {
    log(`fix-proof: ${e.message}`);
    return 2;
  } finally {
    cleanupWorktree(root, tree, linked);
  }

  for (const r of results) {
    log(
      `\n--- ${r.file}: new code ${r.headRun.status} (${r.headRun.ms} ms), old code ${r.baseRun.status} (${r.baseRun.ms} ms)`,
    );
    if (r.baseRun.status !== 'pass') {
      log(`old code, last lines:\n${r.baseRun.tail}`);
    }
    if (r.headRun.status !== 'pass') {
      log(`new code, last lines:\n${r.headRun.tail}`);
    }
  }
  const rows = results.map(r => ({
    file: r.file,
    head: r.headRun.status,
    base: r.baseRun.status,
  }));
  return report(verdict({results: rows, exempt: null, skipped}), rows);
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

module.exports = {
  JEST_ENVIRONMENT,
  changedFiles,
  cleanupWorktree,
  exemption,
  isBugFix,
  isTestSide,
  main,
  runStatus,
  runnerFor,
  verdict,
};
