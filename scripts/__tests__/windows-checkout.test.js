/**
 * Guards the 2 checkout-sensitive assumptions from #288 so the Jest suite gives
 * the same result on a Windows checkout (core.autocrlf=true, PowerShell PATH)
 * as on Linux CI:
 * 1. Shell-script tests run Git Bash, never the bare `bash` that resolves to the
 *    WSL launcher on Windows and drops the backslashes in script paths.
 * 2. Files whose bytes a test pins by SHA-256 are checked out without
 *    line-ending conversion.
 * It also checks that no test starts a program that Windows does not have.
 */
const {execFileSync} = require('child_process');
const fs = require('fs');
const path = require('path');

const {
  bashPathList,
  gitInstallRoot,
  resolveBash,
  toBashPath,
} = require('../lib/bash');

const ROOT = path.join(__dirname, '..', '..');

const walk = dir =>
  fs.readdirSync(dir, {withFileTypes: true}).flatMap(entry => {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) {
      return [];
    }
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });

describe('resolveBash', () => {
  const none = () => false;
  const only = file => candidate => candidate === file;

  it('uses bash from PATH outside Windows', () => {
    expect(resolveBash({platform: 'linux', exists: none})).toBe('bash');
    expect(resolveBash({platform: 'darwin', exists: none})).toBe('bash');
  });

  it('prefers MIMIR_BASH on Windows', () => {
    expect(
      resolveBash({
        platform: 'win32',
        env: {MIMIR_BASH: 'D:\\tools\\bash.exe'},
        exists: none,
      }),
    ).toBe('D:\\tools\\bash.exe');
  });

  it('finds Git Bash under Program Files, not the WSL launcher', () => {
    const gitBash = 'E:\\Apps\\Git\\bin\\bash.exe';
    const found = resolveBash({
      platform: 'win32',
      env: {ProgramFiles: 'E:\\Apps'},
      exists: only(gitBash),
      gitExecPath: () => '',
    });
    expect(found).toBe(gitBash);
    expect(found).not.toMatch(/System32/i);
  });

  it('falls back to the Git install that git --exec-path reports', () => {
    const gitBash = 'D:\\PortableGit\\bin\\bash.exe';
    expect(
      resolveBash({
        platform: 'win32',
        env: {},
        exists: only(gitBash),
        gitExecPath: () => 'D:/PortableGit/mingw64/libexec/git-core\n',
      }),
    ).toBe(gitBash);
  });

  it('fails with a clear message instead of running the WSL bash', () => {
    expect(() =>
      resolveBash({
        platform: 'win32',
        env: {},
        exists: none,
        gitExecPath: () => '',
      }),
    ).toThrow(/Git Bash not found.*MIMIR_BASH/);
  });

  it('reads the install root from git --exec-path', () => {
    expect(
      gitInstallRoot('C:/Program Files/Git/mingw64/libexec/git-core'),
    ).toBe('C:\\Program Files\\Git');
    expect(gitInstallRoot('/usr/lib/git-core')).toBeNull();
  });

  it('runs a script given by a Windows-style absolute path with its arguments intact', () => {
    const result = execFileSync(
      resolveBash(),
      ['-c', 'printf "%s|%s" "$0" "$1"', 'probe', path.join(ROOT, 'x', 'y')],
      {encoding: 'utf8'},
    );
    expect(result).toBe(`probe|${path.join(ROOT, 'x', 'y')}`);
  });
});

describe('bashPathList', () => {
  it('converts a Windows PATH so Git Bash can read it', () => {
    expect(
      bashPathList(
        [
          'C:\\tmp\\bin',
          'C:\\Program Files\\nodejs;D:\\tools',
          '/usr/bin:/bin',
        ],
        'win32',
      ),
    ).toBe('/c/tmp/bin:/c/Program Files/nodejs:/d/tools:/usr/bin:/bin');
  });

  it('joins POSIX lists unchanged and skips empty parts', () => {
    expect(bashPathList(['', '/tmp/bin', '/usr/bin:/bin'], 'linux')).toBe(
      '/tmp/bin:/usr/bin:/bin',
    );
    expect(toBashPath('C:\\x', 'linux')).toBe('C:\\x');
  });

  it('lets the resolved Bash find node through the converted PATH', () => {
    const result = execFileSync(
      resolveBash(),
      ['-c', 'command -v node >/dev/null && echo found'],
      {
        encoding: 'utf8',
        env: {
          PATH: bashPathList([path.dirname(process.execPath), '/usr/bin:/bin']),
        },
      },
    );
    expect(result.trim()).toBe('found');
  });
});

describe('toBashPath', () => {
  it('turns a Windows path into the /c/x/y form Git Bash joins with /', () => {
    expect(toBashPath('C:\\Users\\a b\\x', 'win32')).toBe('/c/Users/a b/x');
    expect(toBashPath('D:/x/y', 'win32')).toBe('/d/x/y');
    expect(toBashPath('/tmp/x', 'linux')).toBe('/tmp/x');
  });

  // A script joins "$dir/name" with `/`; the shell-script tests compare what
  // it prints with toBashPath(path.join(dir, name)), so both must agree (#288).
  it('matches the path a script builds from it and names the same file', () => {
    const dir = path.join(ROOT, 'scripts', 'lib');
    const printed = execFileSync(
      resolveBash(),
      ['-c', 'f="$0/bash.js"; [ -f "$f" ] && printf %s "$f"', toBashPath(dir)],
      {encoding: 'utf8'},
    );
    expect(printed).toBe(toBashPath(path.join(dir, 'bash.js')));
  });
});

describe('test files spawn the resolved Bash', () => {
  const testFiles = ['scripts', 'src', '__tests__', 'jest']
    .map(dir => path.join(ROOT, dir))
    .filter(dir => fs.existsSync(dir))
    .flatMap(walk)
    .filter(file => /[\\/]__tests__[\\/].*\.test\.[jt]sx?$/.test(file));

  it('finds the shell-script tests', () => {
    expect(testFiles.length).toBeGreaterThan(10);
  });

  it.each([
    ['a bare bash command', /(spawn|exec|execFile)(Sync)?\(\s*['"`]bash['"`]/],
    ['an inline Git Bash path', /Program Files\\+Git\\+bin/],
    [
      'a PATH joined with : around a native path',
      /:\$\{process\.env\.PATH\}|execPath\)\}:/,
    ],
  ])('no test uses %s', (_label, pattern) => {
    const offenders = testFiles
      .filter(file => file !== __filename)
      .filter(file => pattern.test(fs.readFileSync(file, 'utf8')))
      .map(file => path.relative(ROOT, file));
    expect(offenders).toEqual([]);
  });

  // Windows has no `zip`, `ruby` or `sed`. A test that starts one fails there,
  // also for a change of jest/setup.ts, which runs every test before a push.
  it('no test starts a program that Windows does not have', () => {
    const start =
      /\b(?:spawn|execFile|exec)(?:Sync)?\(\s*(['"`])([\w.-]+)(?=[\s'"`])/g;
    const started = testFiles
      .filter(file => file !== __filename)
      .flatMap(file =>
        [...fs.readFileSync(file, 'utf8').matchAll(start)].map(
          ([, , program]) =>
            `${path.relative(ROOT, file).replace(/\\/g, '/')}: ${program}`,
        ),
      )
      .filter(line => !/: (node|git)$/.test(line));
    // Skipped where ruby is missing, except in CI.
    expect([...new Set(started)]).toEqual([
      'scripts/__tests__/ios-llama-metal.test.js: ruby',
    ]);
  });
});

const checkAttr = (attr, files) =>
  execFileSync('git', ['check-attr', '-z', attr, '--', ...files], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\0')
    .reduce((rows, part, i, parts) => {
      if (i % 3 === 0 && part) {
        rows.push({file: part, value: parts[i + 2]});
      }
      return rows;
    }, []);

describe('source files check out with LF on every OS', () => {
  // ESLint (prettier/prettier) and the shell scripts expect LF; with
  // core.autocrlf=true a Windows checkout otherwise gets CRLF.
  it.each([
    'scripts/lib/bash.js',
    'src/services/tts/constants.ts',
    'package.json',
  ])('%s', file => {
    expect(checkAttr('eol', [file])).toEqual([{file, value: 'lf'}]);
    expect(fs.readFileSync(path.join(ROOT, file)).includes(13)).toBe(false);
  });
});

describe('test fixtures keep their bytes on checkout', () => {
  // Tests compare fixture bytes (the Phonon manifest by SHA-256, the router
  // SSE captures with their CRLF), so no checkout may rewrite them.
  const fixtures = execFileSync(
    'git',
    ['ls-files', '-z', '--', ':(glob)**/fixtures/**'],
    {cwd: ROOT, encoding: 'utf8'},
  )
    .split('\0')
    .filter(Boolean);

  it('includes the pinned Phonon manifest and the CRLF SSE captures', () => {
    expect(fixtures).toEqual(
      expect.arrayContaining([
        'src/services/tts/engines/phonon/__tests__/fixtures/phonon-31m-en-coreml.manifest.tsv',
        'jest/fixtures/router-wire/sse-unauthorized-401.txt',
      ]),
    );
  });

  it('turns line-ending conversion off for every fixture', () => {
    const converted = checkAttr('text', fixtures)
      .filter(row => row.value !== 'unset')
      .map(row => row.file);
    expect(converted).toEqual([]);
  });

  it('keeps the Phonon manifest LF-only and the SSE captures CRLF', () => {
    const read = file => fs.readFileSync(path.join(ROOT, file));
    expect(
      read(
        'src/services/tts/engines/phonon/__tests__/fixtures/phonon-31m-en-coreml.manifest.tsv',
      ).includes(13),
    ).toBe(false);
    expect(
      read('jest/fixtures/router-wire/sse-unauthorized-401.txt').includes(
        '\r\n',
      ),
    ).toBe(true);
  });
});
