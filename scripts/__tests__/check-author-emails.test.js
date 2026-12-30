/**
 * A commit with a personal email is refused, when it is made (commit-msg hook)
 * and in a pull request (the Fix proof check).
 */
const {spawnSync} = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const CI = path.join(ROOT, 'scripts', 'ci');
const NOREPLY = '1+sample@users.noreply.github.com';
const PERSONAL = 'someone@example.com';

describe('author emails', () => {
  let dir;

  // Without the GIT_* variables of a hook that runs this test, and without the
  // identity and settings of the machine.
  const run = (cmd, args, env = {}) => {
    const clean = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')),
    );
    const r = spawnSync(cmd, args, {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...clean,
        GIT_CONFIG_GLOBAL: os.devNull,
        GIT_CONFIG_NOSYSTEM: '1',
        GITHUB_STEP_SUMMARY: '',
        ...env,
      },
    });
    return {code: r.status, out: `${r.stdout}${r.stderr}`};
  };
  const git = (args, env) => {
    const r = run('git', args, env);
    if (r.code !== 0) {
      throw new Error(`git ${args.join(' ')}: ${r.out}`);
    }
    return r.out.trim();
  };
  const commit = env => {
    git(['commit', '-q', '--allow-empty', '-m', 'change'], env);
    return git(['rev-parse', '--short=8', 'HEAD']);
  };
  const proof = (...args) =>
    run(process.execPath, [
      path.join(CI, 'fix-proof.js'),
      ...['--base', 'main', '--branch', 'feat/1-sample'],
      ...args,
    ]);

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'author-emails-'));
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.name', 'sample']);
    git(['config', 'user.email', NOREPLY]);
    // Already on main, so not the fault of the pull request.
    commit({GIT_AUTHOR_EMAIL: PERSONAL});
    git(['checkout', '-q', '-b', 'feat/1-sample']);
  });

  afterEach(() => fs.rmSync(dir, {recursive: true, force: true}));

  it('accepts a pull request with only noreply emails', () => {
    commit();
    expect(proof('--enforce')).toMatchObject({code: 0});
  });

  it.each([
    ['author', {GIT_AUTHOR_EMAIL: PERSONAL}],
    ['committer', {GIT_COMMITTER_EMAIL: PERSONAL}],
  ])('refuses a pull request with a personal %s email', (role, env) => {
    const bad = commit(env);
    commit();
    const r = proof('--enforce');
    expect(r.code).toBe(1);
    expect(r.out).toContain(`${bad} (${role})`);
    // The log of a public repository must not repeat the address.
    expect(r.out).not.toContain(PERSONAL);
    // Without --enforce it only warns.
    expect(proof()).toMatchObject({
      code: 0,
      out: expect.stringContaining('::warning title=Fix proof::Commits'),
    });
  });

  it('is not skipped by a reason for a missing test', () => {
    commit({GIT_AUTHOR_EMAIL: PERSONAL});
    const body = path.join(dir, 'body.md');
    fs.writeFileSync(body, 'No regression test: only settings change\n');
    expect(proof('--enforce', '--body-file', body).code).toBe(1);
  });

  it('refuses the commit in the commit-msg hook', () => {
    const line = fs
      .readFileSync(path.join(ROOT, '.husky', 'commit-msg'), 'utf8')
      .split('\n')
      .find(l => l.includes('check-author-emails.js'));
    expect(line).toBe('node scripts/ci/check-author-emails.js --next');
    fs.mkdirSync(path.join(dir, 'scripts', 'ci'), {recursive: true});
    fs.copyFileSync(
      path.join(CI, 'check-author-emails.js'),
      path.join(dir, 'scripts', 'ci', 'check-author-emails.js'),
    );
    const hook = path.join(dir, '.git', 'hooks', 'commit-msg');
    fs.mkdirSync(path.dirname(hook), {recursive: true});
    fs.writeFileSync(hook, `#!/bin/sh\n${line}\n`, {mode: 0o755});

    const args = ['commit', '--allow-empty', '-m', 'change'];
    expect(run('git', args).code).toBe(0);
    const byAuthor = run('git', [...args, `--author=Some One <${PERSONAL}>`]);
    expect(byAuthor.code).not.toBe(0);
    expect(byAuthor.out).toContain('the author email is not a noreply address');
    git(['config', 'user.email', PERSONAL]);
    const byBoth = run('git', args);
    expect(byBoth.code).not.toBe(0);
    expect(byBoth.out).toContain('the author and committer email');
    expect(byBoth.out).not.toContain(PERSONAL);
  });

  it('knows a noreply address from one that only looks like it', () => {
    const {isNoreply} = require('../ci/check-author-emails');
    const accepted = [
      NOREPLY,
      'sample@users.noreply.github.com',
      '41898282+github-actions[bot]@users.noreply.github.com',
      'noreply@github.com',
    ];
    const refused = [
      '',
      'sample',
      PERSONAL,
      'me.noreply@example.com',
      'me@users.noreply.github.com.example.com',
    ];
    expect(accepted.filter(e => !isNoreply(e))).toEqual([]);
    expect(refused.filter(isNoreply)).toEqual([]);
  });
});
