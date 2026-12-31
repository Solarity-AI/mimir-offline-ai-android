/**
 * The picker of the "Unit tests" step in ci.yml: a pull request runs the tests
 * its change can reach, a change every test depends on runs all of them, and a
 * picker that fails makes the check red. nightly-tests.yml runs all tests.
 */
const {spawnSync} = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {JEST_ENVIRONMENT} = require('../ci/fix-proof');
const {realModules, replacedModules} = require('../ci/mocked-modules');
const {
  countAdded,
  diskReaders,
  pick,
  readersOf,
  reasonForAll,
} = require('../ci/pick-tests');

const ROOT = path.join(__dirname, '..', '..');
const workflow = name =>
  fs.readFileSync(path.join(ROOT, '.github', 'workflows', name), 'utf8');

describe('pick-tests on a sample repository', () => {
  // sum.js is used by total.js, and each has a test. guide.test.js reads
  // docs/guide.md from the disk, alone.test.js reaches nothing.
  const FILES = {
    'package.json': '{"name": "sample"}\n',
    'jest.config.js': 'module.exports = {transform: {}};\n',
    '.gitignore': 'node_modules\n',
    'docs/guide.md': '# Guide\n',
    'docs/other.md': '# Other\n',
    'jest/helper.js': 'module.exports = 1;\n',
    'src/sum.js': 'module.exports = (a, b) => a + b;\n',
    'src/total.js':
      "const sum = require('./sum');\nmodule.exports = list => list.reduce(sum, 0);\n",
    'tests/sum.test.js':
      "const sum = require('../src/sum');\nit('adds', () => expect(sum(1, 2)).toBe(3));\n",
    'tests/total.test.js':
      "const total = require('../src/total');\nit('adds up', () => expect(total([1, 2])).toBe(3));\n",
    'tests/guide.test.js':
      "const fs = require('fs');\nit('has a title', () => expect(fs.readFileSync('docs/guide.md', 'utf8')).toMatch(/^# /));\n",
    'tests/alone.test.js': "it('is alone', () => expect(1).toBe(1));\n",
  };
  const ALL = [
    'tests/alone.test.js',
    'tests/guide.test.js',
    'tests/sum.test.js',
    'tests/total.test.js',
  ];

  let dir;
  let first;
  let summary;
  const git = (...args) => {
    const r = spawnSync('git', args, {cwd: dir, encoding: 'utf8'});
    if (r.status !== 0) {
      throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    }
    return r.stdout.trim();
  };
  // Commits the files on top of the first commit; null deletes a file.
  const change = files => {
    git('checkout', '-q', '-B', 'change', first);
    for (const [file, text] of Object.entries(files)) {
      const target = path.join(dir, file);
      if (text === null) {
        fs.rmSync(target);
      } else {
        fs.mkdirSync(path.dirname(target), {recursive: true});
        fs.writeFileSync(target, text);
      }
    }
    git('add', '-A');
    git('commit', '-qm', 'change');
  };
  const picked = files => {
    change(files);
    return pick(dir, first).tests;
  };
  // Runs the command as the workflow does.
  const command = (...args) => {
    const r = spawnSync(
      process.execPath,
      ['scripts/ci/pick-tests.js', ...args],
      {
        cwd: dir,
        encoding: 'utf8',
        env: {...process.env, GITHUB_STEP_SUMMARY: summary},
      },
    );
    return {code: r.status, out: r.stdout.trim(), log: r.stderr};
  };

  beforeAll(() => {
    dir = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), 'pick-tests-')),
    );
    summary = path.join(dir, '.git', 'summary.md');
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'test');
    git('config', 'user.email', 'noreply@example.com');
    git('config', 'commit.gpgsign', 'false');
    git('config', 'core.hooksPath', path.join(dir, 'no-hooks'));
    git('config', 'core.autocrlf', 'false');
    for (const [file, text] of Object.entries(FILES)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), {recursive: true});
      fs.writeFileSync(path.join(dir, file), text);
    }
    fs.mkdirSync(path.join(dir, 'scripts', 'ci'), {recursive: true});
    for (const name of ['pick-tests.js', 'mocked-modules.js']) {
      fs.copyFileSync(
        path.join(ROOT, 'scripts', 'ci', name),
        path.join(dir, 'scripts', 'ci', name),
      );
    }
    git('add', '-A');
    git('commit', '-qm', 'first');
    first = git('rev-parse', 'HEAD');
    fs.symlinkSync(
      path.join(ROOT, 'node_modules'),
      path.join(dir, 'node_modules'),
      'junction',
    );
  });

  afterAll(() => {
    // The link first, so that nothing follows it into the real packages.
    fs.unlinkSync(path.join(dir, 'node_modules'));
    fs.rmSync(dir, {recursive: true, force: true});
  });

  it('runs the 1 test that a changed file reaches', () => {
    expect(
      picked({'src/total.js': `// new\n${FILES['src/total.js']}`}),
    ).toEqual(['tests/total.test.js']);
  });

  it('runs a test that reaches the file only through another file', () => {
    expect(picked({'src/sum.js': `// new\n${FILES['src/sum.js']}`})).toEqual([
      'tests/sum.test.js',
      'tests/total.test.js',
    ]);
  });

  it('runs a changed test itself', () => {
    expect(
      picked({
        'tests/alone.test.js': `// new\n${FILES['tests/alone.test.js']}`,
      }),
    ).toEqual(['tests/alone.test.js']);
  });

  it('runs only the tests that read a changed text file', () => {
    expect(picked({'docs/guide.md': '# New\n'})).toEqual([
      'tests/guide.test.js',
    ]);
    expect(command('--base', first, '--text-only').out).toBe('yes');
    expect(picked({'docs/other.md': '# New\n'})).toEqual([]);
    expect(command('--base', first, '--run').code).toBe(0);
  });

  describe('for the app texts', () => {
    // greet.js loads the texts and greet.test.js reaches them only through it.
    const TEXTS = {a: {hello: 'Hello', list: ['x', 'y']}};
    const json = texts => `${JSON.stringify(texts, null, 2)}\n`;
    const EN = 'src/locales/en.json';
    const LOCALE = 'src/locales/__tests__/locales.test.js';
    const NAMES = 'tests/names.test.js';
    const GREET = 'tests/greet.test.js';
    let plain;

    beforeAll(() => {
      plain = first;
      change({
        [EN]: json(TEXTS),
        'src/greet.js': "module.exports = require('./locales/en').a.hello;\n",
        [GREET]:
          "const greet = require('../src/greet');\nit('greets', () => expect(greet).toBe('Hello'));\n",
        [LOCALE]: "it('has texts', () => expect(1).toBe(1));\n",
        [NAMES]:
          "const en = require('../src/locales/en.json');\nit('has a text', () => expect(en.a.hello).toBe('Hello'));\n",
      });
      first = git('rev-parse', 'HEAD');
    });
    afterAll(() => {
      first = plain;
    });

    it('runs the tests of the locales, of the name and of the other changes when texts were only added', () => {
      const more = {a: {...TEXTS.a, bye: 'Bye'}, b: {c: 'C'}};
      expect(picked({[EN]: json(more)})).toEqual([LOCALE, NAMES]);
      expect(command('--base', first).log).toContain(
        'Unit tests: 2 of 7 test files, en.json: 2 texts added, none changed\n',
      );
      expect(
        picked({
          [EN]: json(more),
          'src/total.js': `// new\n${FILES['src/total.js']}`,
        }),
      ).toEqual([LOCALE, NAMES, 'tests/total.test.js']);
    });

    it.each([
      ['changed', json({a: {...TEXTS.a, hello: 'Hi', bye: 'Bye'}})],
      ['removed', json({a: {hello: 'Hello', bye: 'Bye'}})],
      ['only laid out anew', JSON.stringify(TEXTS)],
      ['broken', '{'],
    ])('runs every test that loads them when they were %s', (_, text) => {
      expect(picked({[EN]: text})).toEqual(
        // The locale test of this sample loads nothing.
        [GREET, NAMES],
      );
      expect(command('--base', first).log).not.toContain('en.json');
    });
  });

  it('names the tests that run for each change in the summary', () => {
    const LISTER = 'tests/lister.test.js';
    change({
      [LISTER]:
        "require('child_process').execFileSync('git', ['ls-files']);\nit('lists', () => expect(1).toBe(1));\n",
    });
    expect(pick(dir, first).always).toEqual([LISTER]);
    expect(command('--base', first).log).toContain(
      `Unit tests: 1 of 5 test files\n\nThey list every file, so they run for each change: ${LISTER}\n`,
    );
  });

  describe('for a module that the setup of Jest replaces', () => {
    // screen.js loads store/index.js, which loads store/model.js. The setup puts
    // a mock in the place of store/index.js. The mock and model.js load label.js.
    const STORE_TESTS = {
      // Keeps the mock.
      'tests/screen.test.js':
        "const screen = require('../src/screen');\nit('shows', () => expect(screen).toBe('mock'));\n",
      // Removes the mock.
      'tests/unmocked.test.js':
        "jest.unmock('../src/store');\nconst screen = require('../src/screen');\nit('shows', () => expect(screen).toBe('real'));\n",
      // Loads the real module, but only through a helper.
      'tests/helped.test.js':
        "const real = require('./helper');\nit('is real', () => expect(real.model).toBe('real'));\n",
      // Never meets the replaced module.
      'tests/model.test.js':
        "const model = require('../src/store/model');\nit('is real', () => expect(model).toBe('real'));\n",
    };
    const MODEL = 'src/store/model.js';
    const MODEL_TEXT = "module.exports = require('../label') && 'real';\n";
    const SETUP = 'jest/setup.js';
    const setup = (call = '') =>
      `const mockLabel = require('../src/label');\n${call}`;
    const mock = "jest.mock('../src/store', () => ({model: mockLabel}));\n";
    let plain;

    const start = setupText => {
      first = plain;
      change({
        'jest.config.js':
          "module.exports = {transform: {}, setupFiles: ['./jest/setup.js']};\n",
        [SETUP]: setupText,
        [MODEL]: MODEL_TEXT,
        'src/store/index.js': "module.exports = {model: require('./model')};\n",
        'src/label.js': "module.exports = 'mock';\n",
        'src/screen.js': "module.exports = require('./store').model;\n",
        'tests/helper.js':
          "module.exports = jest.requireActual('../src/store');\n",
        ...STORE_TESTS,
      });
      first = git('rev-parse', 'HEAD');
    };
    const newModel = {[MODEL]: `// new\n${MODEL_TEXT}`};

    beforeAll(() => {
      plain = first;
      start(setup(mock));
    });
    afterAll(() => {
      first = plain;
    });

    it('leaves out the test that keeps the mock, and runs those that load the real module', () => {
      expect(picked(newModel)).toEqual([
        'tests/helped.test.js',
        'tests/model.test.js',
        'tests/unmocked.test.js',
      ]);
    });

    it('runs the test that keeps the mock when the mock itself loads the changed file', () => {
      expect(
        picked({'src/label.js': "// new\nmodule.exports = 'mock';\n"}),
      ).toEqual(Object.keys(STORE_TESTS).sort());
    });

    it('runs every test that imports the file when the setup replaces nothing', () => {
      start(setup());
      expect(picked(newModel)).toEqual(Object.keys(STORE_TESTS).sort());
    });
  });

  it('runs every test for a shared file, a deleted file or a missing base', () => {
    expect(picked({'jest/helper.js': 'module.exports = 2;\n'})).toEqual(ALL);
    expect(picked({'docs/other.md': null})).toEqual(ALL);
    expect(command('--base', first, '--text-only').out).toBe('no');
    expect(pick(dir, 'f'.repeat(40)).tests).toEqual(ALL);
    expect(command('--base', 'f'.repeat(40), '--text-only').out).toBe('no');
  });

  it('is red when a picked test fails, and green when it passes', () => {
    change({'src/total.js': 'module.exports = () => 3;\n'});
    const green = command('--base', first, '--run');
    expect(green.code).toBe(0);
    expect(green.log).toContain('Unit tests: 1 of 4 test files\n');
    expect(fs.readFileSync(summary, 'utf8')).toContain('1 of 4 test files');
    change({'src/total.js': 'module.exports = () => 4;\n'});
    expect(command('--base', first, '--run').code).toBe(1);
  });

  it.each([
    ['a part of the tests', 'src/total.js', '1 of 4'],
    ['every test', 'jest/helper.js', '4 of 4'],
  ])('uses all processors for %s', (_, file, count) => {
    // The reporter prints how many test processes Jest may start. It is in the
    // base commit, because a change of the Jest settings picks every test.
    change({
      'jest.config.js':
        "module.exports = {transform: {}, reporters: ['<rootDir>/workers.js']};\n",
      'workers.js':
        'module.exports = class {\n  constructor({maxWorkers}) {\n    console.log(`workers: ${maxWorkers}`);\n  }\n};\n',
    });
    const base = git('rev-parse', 'HEAD');
    fs.writeFileSync(path.join(dir, file), `// new\n${FILES[file]}`);
    git('commit', '-qam', 'use');
    const run = command('--base', base, '--run');
    expect(run.code).toBe(0);
    expect(run.log).toContain(`Unit tests: ${count} test files`);
    expect(run.out).toBe(`workers: ${os.availableParallelism()}`);
  });

  describe('for the coverage in the summary', () => {
    const TABLE =
      '| Folder | Lines | Branches | Functions |\n|---|---|---|---|\n';
    // Its test runs 3 of 4 lines, 1 of 2 branches and the only function.
    const HALF =
      'module.exports = n => {\n  if (n === 0) {\n    return 0;\n  }\n  return n * 2;\n};\n';
    const HALF_TEST =
      "const half = require('../src/a/b/c/half');\nit('doubles', () => expect(half(2)).toBe(4));\n";
    let plain;

    // What a run adds to the summary of the job.
    const added = (base = first) => {
      fs.rmSync(summary, {force: true});
      const {code} = command('--base', base, '--run');
      return {code, text: fs.readFileSync(summary, 'utf8')};
    };

    beforeAll(() => {
      plain = first;
      change({
        'jest.config.js': `module.exports = {
          transform: {},
          collectCoverage: true,
          coverageProvider: 'babel',
          collectCoverageFrom: ['src/**/*.js', '!**/types.js'],
          coverageThreshold: {global: {lines: 100}},
        };\n`,
        'src/a/b/c/half.js': HALF,
        'tests/half.test.js': HALF_TEST,
      });
      first = git('rev-parse', 'HEAD');
    });
    afterAll(() => {
      first = plain;
    });

    it('counts only the changed files, without the minimum of the full run', () => {
      change({
        'src/a/b/c/half.js': `// new\n${HALF}`,
        'src/a/b/types.js': 'module.exports = 1;\n',
      });
      expect(added()).toEqual({
        code: 0,
        text: `Unit tests: 1 of 5 test files\n\nCoverage of the changed app files per folder, by the tests above:\n\n${TABLE}| \`src/a/b\` | 75% (3 of 4) | 50% (1 of 2) | 100% (1 of 1) |\n`,
      });
    });

    it('shows a changed file that no picked test runs as not covered', () => {
      change({
        'src/new/lonely.js': 'module.exports = () => 1;\n',
        'tests/alone.test.js': `// new\n${FILES['tests/alone.test.js']}`,
      });
      const {code, text} = added();
      expect(code).toBe(0);
      expect(text).toContain(
        '| `src/new` | 0% (0 of 1) | none | 0% (0 of 1) |',
      );
    });

    it('stays red with a table when a test fails', () => {
      change({'src/a/b/c/half.js': HALF.replace('n * 2', 'n * 3')});
      const {code, text} = added();
      expect(code).toBe(1);
      expect(text).toContain('| `src/a/b` |');
    });

    it('has no table when no app file changed', () => {
      change({
        'tests/alone.test.js': `// new\n${FILES['tests/alone.test.js']}`,
      });
      expect(added()).toEqual({
        code: 0,
        text: 'Unit tests: 1 of 5 test files\n',
      });
    });

    it('counts every folder when all tests run, and keeps the minimum', () => {
      change({'jest/helper.js': 'module.exports = 2;\n'});
      const {code, text} = added();
      // half.js is below the 100% of the settings.
      expect(code).toBe(1);
      expect(text).toContain(`Coverage of the app per folder:\n\n${TABLE}`);
      expect(text).toContain('| `src` | 100% ');
      expect(text).toContain('| `src/a/b` | 75% ');
    });
  });

  it('is red when the picker itself fails', () => {
    change({
      'src/sum.js': 'module.exports = 1;\n',
      'jest.config.js': 'throw 1;\n',
    });
    const broken = command('--base', first, '--run');
    expect(broken.code).toBe(2);
    expect(broken.log).toContain('pick-tests: jest --listTests');
    expect(command('--run').code).toBe(2);
    expect(command('--base', first, '--all').code).toBe(2);
  });
});

describe('The rules of the picker', () => {
  const modified = file => reasonForAll([{status: 'M', file}]);

  it.each([
    '.github/workflows/ci.yml',
    '__mocks__/stores/uiStore.ts',
    'babel.config.js',
    'jest.config.js',
    'jest/test-utils.tsx',
    'package.json',
    'patches/a.patch',
    'scripts/ci/mocked-modules.js',
    'scripts/ci/pick-tests.js',
    'tsconfig.json',
    'yarn.lock',
  ])('runs every test when %s changed', file => {
    expect(modified(file)).toBe(`every test depends on ${file}`);
  });

  it('counts every file Jest loads around a test as shared', () => {
    const own = [...JEST_ENVIRONMENT].filter(f => !/node_modules/.test(f));
    expect(own.length).toBeGreaterThan(30);
    expect(own.filter(file => !modified(file))).toEqual([]);
  });

  it('counts new app texts, and none when an old one is not the same', () => {
    const old = {a: {x: '1', list: ['p', 'q']}, b: '2'};
    expect(countAdded(old, old)).toBe(0);
    expect(countAdded(old, {...old, c: {d: '3', e: {f: '4'}}})).toBe(2);
    expect(countAdded(old, {...old, b: '3', c: '3'})).toBeNull();
    expect(countAdded(old, {a: old.a, c: '3'})).toBeNull();
    expect(countAdded(old, {...old, a: '1'})).toBeNull();
    expect(countAdded(old, {...old, b: {x: '2'}})).toBeNull();
    expect(
      countAdded(old, {...old, a: {x: '1', list: ['p', 'q', 'r']}}),
    ).toBeNull();
  });

  it('runs every test when it finds no change', () => {
    expect(reasonForAll([])).toBe('no changed file was found');
    expect(modified('src/utils/excerpt.ts')).toBeNull();
    expect(modified('jest/__tests__/a.test.ts')).toBeNull();
  });

  it('finds the tests that read a file through a script they start', () => {
    const readers = [
      {file: 'a.test.js', text: "run('check.sh')"},
      {file: 'check.sh', text: 'grep -q name ios/Podfile'},
      {file: 'b.test.js', text: "read('build.gradle')"},
      {file: 'lists.test.js', text: 'fs.readdirSync(folder)'},
      {file: 'builds-name.test.js', text: 'read(`${name}.yml`)'},
    ];
    expect(readersOf(['ios/Podfile'], readers).sort()).toEqual([
      'a.test.js',
      'builds-name.test.js',
      'check.sh',
      'lists.test.js',
    ]);
    expect(readersOf(['docs/a.md'], readers)).toEqual([]);
  });

  it('finds a test that lists folders only for a file in a folder it names', () => {
    const lists = 'fs.readdirSync(folder);';
    const file = 'scripts/__tests__/a.test.js';
    const finds = (text, changed, others = []) =>
      readersOf([changed], [{file, text: `${lists} ${text}`}, ...others])
        .length > 0;

    expect(finds("'ios/App'", 'ios/App/Images/a.png')).toBe(true);
    expect(finds("'ios/App'", 'ios/Other/a.png')).toBe(false);
    expect(finds("'ios/App'", 'src/a.ts')).toBe(false);
    // The path is put together, or its end is.
    expect(finds("path.join(ROOT, 'ios', 'App')", 'ios/App/a')).toBe(true);
    expect(finds("path.join(__dirname, '..', 'lib')", 'scripts/lib/a.js')).toBe(
      true,
    );
    expect(finds('`../../ios/${name}.png`', 'ios/a.png')).toBe(true);
    // The way to the root is not a folder.
    expect(finds("path.join(__dirname, '..', '..')", 'src/a.ts')).toBe(false);
    // Jest follows an import by itself, but not a name that is put together.
    expect(finds("from '../../src/a';", 'src/b.ts')).toBe(false);
    expect(finds("jest.mock('../../src/a')", 'src/b.ts')).toBe(false);
    expect(finds('require(`../../src/${name}.json`)', 'src/b.ts')).toBe(true);
    // A folder of the app stands for the whole app.
    expect(finds("'src/locales'", 'src/components/a.tsx')).toBe(true);
    // Its own folder needs no name, and a file in the root has no folder.
    expect(finds('', 'scripts/__tests__/data/a.txt.js')).toBe(true);
    expect(finds('', 'app.json')).toBe(true);
    // The script it starts names the folder.
    const script = {file: 'scripts/icons.sh', text: 'ls "ios/App"'};
    expect(finds("run('icons.sh')", 'ios/App/a.png', [script])).toBe(true);
    expect(finds("run('icons.sh')", 'src/a.ts', [script])).toBe(false);
  });

  it.each(["execFileSync('git', ['ls-files'])", "sh('git grep -l name')"])(
    'finds a test that lists every tracked file for each change: %s',
    text => {
      const file = 'scripts/__tests__/a.test.js';
      expect(readersOf(['src/a.ts'], [{file, text}])).toEqual([file]);
    },
  );

  it.each([
    ['settings get global airplane_mode_on', false],
    ["mkdtempSync('merge-glob-')", false],
    ["glob('*.png')", true],
    ["require('fast-glob')", true],
  ])('takes %s for a list of files: %s', (text, isList) => {
    const readers = [{file: 'src/a.test.js', text}];
    expect(readersOf(['src/b.ts'], readers)).toHaveLength(isList ? 1 : 0);
  });

  describe('in this repository', () => {
    const readers = diskReaders(ROOT);
    const SLOW = [
      'scripts/s25/__tests__/catalog-check.test.ts',
      'scripts/__tests__/generate-app-icons.test.js',
      'scripts/s25/__tests__/offline-gate.test.ts',
      'scripts/s25/__tests__/run-gates.test.ts',
      'scripts/s25/__tests__/verify-models.test.ts',
    ];

    it('leave out the slow script tests for a change of the app, and keep those that read it', () => {
      const found = readersOf(['src/components/New/New.tsx'], readers);
      expect(readers.map(r => r.file)).toEqual(expect.arrayContaining(SLOW));
      expect(found.filter(f => SLOW.includes(f))).toEqual([]);
      expect(found).toEqual(
        expect.arrayContaining([
          'scripts/__tests__/mimir-name.test.js',
          'scripts/__tests__/principles-docs.test.js',
          'scripts/__tests__/validate-l10n.test.js',
          'scripts/__tests__/verify-fonts.test.js',
          'scripts/__tests__/windows-checkout.test.js',
          'src/components/MarkdownView/__tests__/invariants.test.ts',
          'src/components/ui/__tests__/invariants.test.ts',
          'src/theme/tokens/__tests__/invariants.test.ts',
        ]),
      );
    });

    it.each([
      ['scripts/s25/run-gates.sh', 'scripts/s25/__tests__/run-gates.test.ts'],
      [
        'ios/PocketPal/Images.xcassets/New.imageset/new.png',
        'scripts/__tests__/generate-app-icons.test.js',
      ],
      [
        '.github/actions/new/action.yml',
        'scripts/__tests__/release-workflow.test.js',
      ],
    ])('run for %s: %s', (file, test) => {
      expect(readersOf([file], readers)).toContain(test);
    });
  });
});

describe('The modules the setup of Jest replaces', () => {
  it('are found in the real setup file', () => {
    const names = replacedModules(
      fs.readFileSync(path.join(ROOT, 'jest', 'setup.ts'), 'utf8'),
    );
    expect(names).toEqual(
      expect.arrayContaining([
        '../src/store',
        '../src/database',
        '../src/services/downloads',
      ]),
    );
  });

  it('do not count without a factory, inside a comment or as a package', () => {
    expect(
      replacedModules(
        [
          "jest.mock('../src/a', () => ({}));",
          "jest.mock(\n  '../src/b',\n  () => ({}),\n);",
          "jest.mock('../src/c');",
          "// jest.mock('../src/d', () => ({}));",
          "/*\njest.mock('../src/e', () => ({}));\n*/",
          "jest.mock('package', () => ({}));",
        ].join('\n'),
      ),
    ).toEqual(['../src/a', '../src/b']);
  });

  it('are real for a test that asks for them, in each way to write it', () => {
    expect(
      realModules(
        [
          "jest.unmock('../a');",
          "jest\n  .dontMock('../b');",
          "jest.requireActual<typeof import('../c')>(\n  '../c',\n);",
        ].join('\n'),
      ),
    ).toEqual({names: ['../a', '../b', '../c'], unclear: false});
    expect(realModules('jest.requireActual(name)').unclear).toBe(true);
    expect(realModules("jest.mock('../a', () => ({}));")).toEqual({
      names: [],
      unclear: false,
    });
  });
});

describe('The workflows of the unit tests', () => {
  it('pick the tests on a pull request, against the commit it merges into', () => {
    const ci = workflow('ci.yml');
    // The checkout is the merge of the pull request into main, so its 1st
    // parent is main. Without a 2nd commit there is no base, and all tests run.
    const checkout = ci
      .split('- name: Check out code\n')[1]
      .split('- name:')[0];
    expect(checkout).toMatch(/^ {10}fetch-depth: 2$/m);
    const step = ci.split('- name: Unit tests\n')[1];
    expect(step).toContain('node scripts/ci/pick-tests.js --base HEAD^1 --run');
    expect(ci).not.toContain('continue-on-error');
  });

  it('run every test at night at a time of their own, on a runner of GitHub', () => {
    const night = workflow('nightly-tests.yml');
    const starts = fs
      .readdirSync(path.join(ROOT, '.github', 'workflows'))
      .flatMap(name => [...workflow(name).matchAll(/cron: '([^']+)'/g)])
      .map(m => m[1]);
    expect(new Set(starts).size).toBe(starts.length);
    const [, minute, hour] = /cron: '(\d+) (\d+) \* \* \*'/.exec(night);
    // 02:00 to 05:00 in Dallas, which is 5 hours behind UTC in summer and 6 in
    // winter.
    for (const offset of [5, 6]) {
      const local = Number(hour) - offset + Number(minute) / 60;
      expect(local).toBeGreaterThanOrEqual(2);
      expect(local).toBeLessThan(5);
    }
    expect(night).toContain('run: yarn test --silent');
    expect(night).toContain('yarn test:run-e2e');
    expect(night).toContain('yarn test:analyze-tts-audio');
    expect([...night.matchAll(/runs-on: (.*)/g)].map(m => m[1])).toEqual([
      'ubuntu-latest',
      'ubuntu-latest',
    ]);
  });

  it('open 1 issue for a red night and add a comment on later ones', () => {
    const alert = workflow('nightly-tests.yml').split('\n  alert:')[1];
    expect(alert).toContain('if: failure()');
    expect(alert).toContain('issues: write');
    expect(alert.indexOf('gh issue comment')).toBeGreaterThan(-1);
    expect(alert.indexOf('gh issue create')).toBeGreaterThan(-1);
  });
});
