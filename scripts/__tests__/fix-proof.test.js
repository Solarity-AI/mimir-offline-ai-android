/**
 * The Fix proof check: a pull request whose new test passes on the old code is
 * refused, and one whose new test fails there is accepted.
 */
const {spawnSync} = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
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
} = require('../ci/fix-proof');

const ROOT = path.join(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'ci', 'fix-proof.js');

const git = (cwd, ...args) => {
  const r = spawnSync('git', args, {cwd, encoding: 'utf8'});
  if (r.status !== 0) {
    throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  }
  return r.stdout;
};

describe('fix-proof on a sample repository', () => {
  // main has a bug in src/sum.js. Each test commits its own branch on top.
  let dir;
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), {recursive: true});
    fs.writeFileSync(path.join(dir, file), text);
  };
  const branch = (name, files) => {
    git(dir, 'checkout', '-q', '-B', name, 'main');
    Object.entries(files).forEach(([file, text]) => write(file, text));
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', name);
  };
  const FIXED = 'module.exports = (a, b) => a + b;\n';
  const sumTest = (a, b, sum) =>
    `const sum = require('../sum');\nit('adds', () => expect(sum(${a}, ${b})).toBe(${sum}));\n`;

  // Runs the command as the workflow does.
  const check = (
    name,
    body = 'Fixes #1',
    args = ['--branch', name, '--enforce'],
  ) => {
    const summary = path.join(dir, '..', `${path.basename(dir)}.summary.md`);
    const bodyFile = path.join(dir, '..', `${path.basename(dir)}.body.md`);
    fs.writeFileSync(summary, '');
    fs.writeFileSync(bodyFile, body);
    const r = spawnSync(
      process.execPath,
      [SCRIPT, '--base', 'main', '--body-file', bodyFile, ...args],
      {
        cwd: dir,
        encoding: 'utf8',
        env: {...process.env, GITHUB_STEP_SUMMARY: summary},
      },
    );
    const text = fs.readFileSync(summary, 'utf8');
    fs.rmSync(summary);
    fs.rmSync(bodyFile);
    return {code: r.status, out: `${r.stdout}${r.stderr}`, summary: text};
  };

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fix-proof-sample-'));
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'config', 'user.name', 'sample');
    git(dir, 'config', 'user.email', 'sample@users.noreply.github.com');
    fs.symlinkSync(
      path.join(ROOT, 'node_modules'),
      path.join(dir, 'node_modules'),
      'junction',
    );
    write('.gitignore', 'node_modules\n');
    write('jest.config.js', 'module.exports = {transform: {}};\n');
    write('src/sum.js', 'module.exports = (a, b) => a - b;\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'base');
  }, 60_000);

  afterAll(() => {
    fs.unlinkSync(path.join(dir, 'node_modules'));
    fs.rmSync(dir, {recursive: true, force: true});
  });

  it('accepts a pull request whose test fails on the old code', () => {
    branch('fix/1-sum', {
      'src/sum.js': FIXED,
      'src/__tests__/sum.test.js': sumTest(2, 3, 5),
    });
    const r = check('fix/1-sum');
    expect(r.summary).toContain('## Fix proof: ✅ proved');
    expect(r.summary).toContain('`src/__tests__/sum.test.js` | fail | pass |');
    expect(r.code).toBe(0);
    // The temporary tree is gone.
    expect(git(dir, 'worktree', 'list').trim().split('\n')).toHaveLength(1);
  }, 120_000);

  // 2 - 0 is 2 as well, so this test never saw the bug.
  it.each(['fix/2-weak', 'feat/2-weak'])(
    'refuses a pull request whose test passes on the old code too: %s',
    name => {
      branch(name, {
        'src/sum.js': FIXED,
        'src/__tests__/sum.test.js': sumTest(2, 0, 2),
      });
      const r = check(name);
      expect(r.summary).toContain('## Fix proof: ❌ green-on-base');
      expect(r.summary).toContain(
        '`src/__tests__/sum.test.js` | pass | pass |',
      );
      expect(r.out).toContain('::error title=Fix proof::No proof: every');
      expect(r.code).toBe(1);
    },
    120_000,
  );

  it('refuses a bug fix without a test, unless the text gives a reason', () => {
    branch('fix/3-none', {'src/sum.js': FIXED});
    expect(check('fix/3-none')).toMatchObject({
      code: 1,
      summary: expect.stringContaining('❌ no-test'),
    });
    const reason = 'Fixes #3\n\nNo regression test: only build settings change';
    expect(check('fix/3-none', reason)).toMatchObject({
      code: 0,
      summary: expect.stringContaining('✅ exempt'),
    });
    // Without --enforce it only warns.
    expect(check('fix/3-none', '', ['--branch', 'fix/3-none'])).toMatchObject({
      code: 0,
      out: expect.stringContaining('::warning title=Fix proof::No proof'),
    });
  }, 120_000);

  it('accepts a feature without a test, and one that changes only tests', () => {
    branch('feat/5-code', {'src/sum.js': FIXED});
    expect(check('feat/5-code')).toMatchObject({
      code: 0,
      summary: expect.stringContaining('this is no bug fix'),
    });
    // By hand, without --branch: the checked-out branch counts.
    branch('feat/6-tests', {'src/__tests__/sum.test.js': sumTest(2, 0, 2)});
    expect(check('feat/6-tests', '', ['--enforce'])).toMatchObject({
      code: 0,
      summary: expect.stringContaining('only tests and their helpers changed'),
    });
  }, 60_000);

  it('reads every changed path as it is and names a test it cannot run', () => {
    const kotlin = 'android/app/src/test/java/a/DownloadTest.kt';
    git(dir, 'checkout', '-q', '-B', 'fix/4-names', 'main');
    git(dir, 'rm', '-q', 'src/sum.js');
    write(kotlin, 'class DownloadTest\n');
    write('docs/a b.md', '');
    write('docs/größe.md', '');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'names');
    expect(check('fix/4-names').summary).toContain(
      `1 changed test file(s) this check cannot run: ${kotlin}`,
    );
    const diff = ['diff', '--no-renames', '--name-status', '-z', 'main'];
    expect(changedFiles(git(dir, ...diff, 'HEAD'))).toEqual([
      {status: 'A', file: kotlin},
      {status: 'A', file: 'docs/a b.md'},
      {status: 'A', file: 'docs/größe.md'},
      {status: 'D', file: 'src/sum.js'},
    ]);
  }, 60_000);
});

describe('fix-proof rules', () => {
  it.each([
    ['No regression test: only the CI settings change', true],
    ['Fixes #1\n\nno regression test: a typo in a comment', true],
    ['No regression test: the <Text> wrap is a build fix', true],
    // The placeholder of the check's own message, and rows of dots or dashes.
    ['No regression test: <reason>', false],
    ['No regression test: ........', false],
    ['No regression test: -- -- --', false],
    ['No regression test: n/a', false],
    ['It has a test. No regression test: was missing before', false],
    ['', false],
  ])('%j exempts: %s', (body, exempts) => {
    expect(exemption(body) !== null).toBe(exempts);
  });

  it('counts a run that did not finish as an error, not as a failed test', () => {
    expect(runStatus({status: 0, signal: null})).toBe('pass');
    expect(runStatus({status: 1, signal: null})).toBe('fail');
    expect(runStatus({status: null, signal: 'SIGKILL'})).toBe('error');
    expect(runStatus({status: null, error: new Error('ENOENT')})).toBe('error');
  });

  it.each([
    ['proved', [['fail', 'pass']]],
    [
      'proved',
      [
        ['fail', 'pass'],
        ['pass', 'pass'],
      ],
    ],
    [
      'proved',
      [
        ['error', 'pass'],
        ['fail', 'pass'],
      ],
    ],
    ['green-on-base', [['pass', 'pass']]],
    [
      'red-on-head',
      [
        ['fail', 'pass'],
        ['fail', 'fail'],
      ],
    ],
    ['red-on-head', [['fail', 'error']]],
    ['base-error', [['error', 'pass']]],
    ['no-test', []],
  ])('says %s for old and new code results %j', (kind, runs) => {
    const results = runs.map(([base, head], i) => ({file: `${i}`, base, head}));
    const v = verdict({results, exempt: null});
    expect(v.kind).toBe(kind);
    expect(v.ok).toBe(kind === 'proved');
  });

  it.each([
    ['fix/390-all-tests-on-windows', true],
    ['feat/12-bug-wrong-size', true],
    ['feat/32-document-text-page', false],
    ['feat/33-debug-panel', false],
  ])('takes %s for a bug fix: %s', (name, fix) => {
    expect(isBugFix(name)).toBe(fix);
  });

  it('runs each test with the runner of its package', () => {
    const jest = runnerFor('src/a/__tests__/b.test.tsx');
    expect(jest).toMatchObject({cwd: '.', pkg: '.'});
    expect(jest.args).toEqual(
      expect.arrayContaining(['--coverage=false', '--runTestsByPath']),
    );
    expect(runnerFor('e2e/api/openai-compat.test.ts')).toMatchObject({
      cwd: 'e2e',
      pkg: 'e2e',
    });
    expect(runnerFor('e2e/specs/quick-smoke.spec.ts')).toBeNull();
    expect(runnerFor('android/app/src/test/java/a/BTest.kt')).toBeNull();
    expect(runnerFor('src/a/b.ts')).toBeNull();
  });

  it('takes tests and their helpers from the pull request, never the fix', () => {
    for (const file of [
      'src/a/__tests__/b.test.tsx',
      'src/a/__tests__/__snapshots__/b.test.tsx.snap',
      'jest/fixtures/models.ts',
      'jest/test-utils.tsx',
      '__mocks__/stores/uiStore.ts',
      'android/app/src/test/resources/robolectric.properties',
    ]) {
      expect([file, isTestSide(file)]).toEqual([file, true]);
    }
    for (const file of [
      'src/a/b.ts',
      'scripts/ci/fix-proof.js',
      'jest.config.js',
      'jest/setup.ts',
      '__mocks__/external/llama.rn.ts',
      'android/app/src/main/java/com/pocketpalai/testmode/A.kt',
    ]) {
      expect([file, isTestSide(file)]).toEqual([file, false]);
    }
  });

  it('finds the files jest.config.js loads around every test', () => {
    const missing = [...JEST_ENVIRONMENT].filter(
      file => !fs.existsSync(path.join(ROOT, file)),
    );
    expect(missing).toEqual([]);
  });

  it('unlinks node_modules before git removes the worktree', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fix-proof-links-'));
    const real = path.join(dir, 'real');
    const tree = path.join(dir, 'tree');
    const link = path.join(tree, 'node_modules');
    fs.mkdirSync(real);
    fs.mkdirSync(tree);
    fs.writeFileSync(path.join(real, 'kept.txt'), 'kept');
    fs.symlinkSync(real, link, 'junction');
    let linkedAtRemove = null;
    cleanupWorktree(dir, tree, [link], () => {
      linkedAtRemove = fs.existsSync(link);
    });
    expect(linkedAtRemove).toBe(false);
    expect(fs.existsSync(tree)).toBe(false);
    expect(fs.readFileSync(path.join(real, 'kept.txt'), 'utf8')).toBe('kept');
    fs.rmSync(dir, {recursive: true, force: true});
  });

  it('exits 2 on bad options', () => {
    const log = jest.fn();
    expect(main([], {log})).toBe(2);
    expect(main(['--base'], {log})).toBe(2);
    expect(main(['--base', 'main', '--nope'], {log})).toBe(2);
  });
});

describe('Fix proof workflow', () => {
  const workflow = fs.readFileSync(
    path.join(ROOT, '.github', 'workflows', 'fix-proof.yml'),
    'utf8',
  );
  const on = workflow.slice(
    workflow.indexOf('\non:'),
    workflow.indexOf('\npermissions:'),
  );

  it('starts only for a pull request that changes code or tests', () => {
    expect(on.match(/^ {2}\w+:/gm)).toEqual(['  pull_request:']);
    const paths = [...on.matchAll(/^ {6}- '(.+)'$/gm)].map(m => m[1]);
    expect(paths).toEqual(
      expect.arrayContaining(['src/**', 'scripts/**', '!**/*.md']),
    );
    expect(paths.filter(p => /^(\*\*|docs|assets|fastlane)/.test(p))).toEqual(
      [],
    );
  });

  it('skips forks and drafts, and refuses instead of only reporting', () => {
    expect(workflow).toContain(
      'if: github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.draft == false',
    );
    expect(workflow).toMatch(
      /node scripts\/ci\/fix-proof\.js [^#]*--enforce$/m,
    );
  });

  // Text and branch names of a pull request are input: they reach the shell as
  // variables, never as part of the script.
  it('puts no expression into a shell script', () => {
    const scripts = workflow.split(/\n\s+run: /).slice(1);
    expect(scripts).toHaveLength(2);
    for (const script of scripts) {
      expect(script.split(/\n\s+- name: /)[0]).not.toContain('${{');
    }
  });
});
