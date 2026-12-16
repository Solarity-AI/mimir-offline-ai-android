#!/usr/bin/env node
// The smallest check that covers a change before it is pushed ("yarn check:push").
//
// It runs the same tools as CI, limited to what the change can break:
//   - ESLint on the changed JS/TS files,
//   - the root typecheck when any TS file changed,
//   - the e2e package typecheck when e2e/ or an app module it imports changed,
//   - Jest on the tests related to the changed files.
//
// Jest runs without coverage here: the coverage threshold in jest.config.js is
// a whole-suite gate (CI runs the full suite with it), and a partial run always
// misses it. The full suite still runs in CI.
//
// Changed files come from PUSH_CHECK_FILES (a file, 1 path per line), else
// `git diff --name-only <PUSH_CHECK_BASE or origin/main>...HEAD`.

const {execFileSync, spawnSync} = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CODE = /\.(js|jsx|ts|tsx|mjs|cjs)$/;
const TS = /\.(ts|tsx)$/;
// Root files whose change can affect every test or the typecheck.
const GLOBAL = new Set([
  'package.json',
  'yarn.lock',
  'tsconfig.json',
  'babel.config.js',
  'jest.config.js',
  'jest/setup.ts',
]);

function changedFiles(env = process.env) {
  if (env.PUSH_CHECK_FILES && fs.existsSync(env.PUSH_CHECK_FILES)) {
    return fs
      .readFileSync(env.PUSH_CHECK_FILES, 'utf8')
      .split('\n')
      .map(s => s.trim())
      .filter(Boolean);
  }
  const base = env.PUSH_CHECK_BASE || 'origin/main';
  return execFileSync('git', ['diff', '--name-only', `${base}...HEAD`], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean);
}

// The commands that cover `files` (paths relative to the repo root).
// `exists` tells deleted files apart (they are not linted or tested).
function plan(files, exists = f => fs.existsSync(path.join(ROOT, f))) {
  const present = files.filter(exists);
  const e2e = files.filter(f => f.startsWith('e2e/'));
  const app = present.filter(f => !f.startsWith('e2e/'));
  const appCode = app.filter(f => CODE.test(f));
  const global = files.some(f => GLOBAL.has(f));
  const cmds = [];

  const lintable = present.filter(f => CODE.test(f));
  if (lintable.length) {
    cmds.push({what: 'lint', cmd: 'npx', args: ['eslint', ...lintable]});
  }
  if (global || files.some(f => TS.test(f) && !f.startsWith('e2e/'))) {
    cmds.push({what: 'typecheck', cmd: 'npx', args: ['tsc', '--noEmit']});
  }
  // e2e imports a few pure app modules (src/utils, src/store types), so an
  // app TS change can break it as well.
  if (e2e.length || global || files.some(f => TS.test(f))) {
    cmds.push({
      what: 'e2e typecheck',
      cmd: 'yarn',
      args: ['--cwd', 'e2e', 'typecheck'],
    });
  }
  if (global) {
    cmds.push({
      what: 'unit tests (all, a root config changed)',
      cmd: 'npx',
      args: ['jest', '--coverage=false', '--silent'],
    });
  } else if (appCode.length) {
    cmds.push({
      what: 'related unit tests',
      cmd: 'npx',
      args: [
        'jest',
        '--findRelatedTests',
        '--passWithNoTests',
        '--coverage=false',
        '--silent',
        ...appCode,
      ],
    });
  }
  return cmds;
}

const WIN_CMD_SHIMS = new Set(['npx', 'yarn']);

function spawnSpec(
  cmd,
  args,
  platform = process.platform,
  comSpec = process.env.ComSpec || 'cmd.exe',
) {
  if (platform === 'win32' && WIN_CMD_SHIMS.has(cmd)) {
    return {cmd: comSpec, args: ['/d', '/s', '/c', cmd, ...args]};
  }
  return {cmd, args};
}

function runCommand(c, spawn = spawnSync) {
  const spec = spawnSpec(c.cmd, c.args);
  const r = spawn(spec.cmd, spec.args, {cwd: ROOT, stdio: 'inherit'});
  if (r.error) {
    console.error(`check:push: ${c.what} failed (${r.error.message})`);
    return 1;
  }
  if (r.status !== 0) {
    console.error(`check:push: ${c.what} failed`);
    return r.status || 1;
  }
  return 0;
}

function main() {
  const files = changedFiles();
  const cmds = plan(files);
  if (!cmds.length) {
    console.log('check:push: no code change, nothing to run');
    return 0;
  }
  for (const c of cmds) {
    console.log(`check:push: ${c.what}`);
    const code = runCommand(c);
    if (code !== 0) {
      return code;
    }
  }
  console.log('check:push: all passed');
  return 0;
}

if (require.main === module) {
  process.exit(main());
}

module.exports = {plan, changedFiles, spawnSpec, runCommand};
