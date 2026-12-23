/**
 * Every Android build compiled all C++ and Kotlin again: the checkout wipes the
 * build folders and no cache was on. Compiled code now stays on the runner's
 * disk. These tests guard that only the debug build uses it, that the JVM tests
 * still run every time, and that no cache can fail a build or fill the disk.
 */
const {spawnSync} = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {pathToFileURL} = require('url');
const {resolveBash} = require('../lib/bash');

const ROOT = path.join(__dirname, '..', '..');
const SETUP = path.join(ROOT, 'scripts', 'ci', 'setup-ccache.sh');
const TRIM = path.join(ROOT, 'scripts', 'ci', 'trim-gradle-cache.js');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const slashes = file => file.replace(/\\/g, '/');

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-cache-'));
});
afterEach(() => {
  fs.rmSync(dir, {recursive: true, force: true});
});

describe('Android build workflow', () => {
  const workflow = read('.github/workflows/android-build.yml');
  const gradleCall = task =>
    workflow
      .split('\n')
      .find(line => line.includes('./gradlew') && line.endsWith(` ${task}`));

  it('builds the APK with the Gradle build cache', () => {
    expect(gradleCall('assembleProdDebug')).toContain(' --build-cache ');
  });

  it('sets up both caches before the build', () => {
    const setup = workflow.indexOf('bash scripts/ci/setup-ccache.sh');
    const trim = workflow.indexOf('node scripts/ci/trim-gradle-cache.js');
    expect(setup).toBeGreaterThan(-1);
    expect(trim).toBeGreaterThan(-1);
    expect(Math.max(setup, trim)).toBeLessThan(workflow.indexOf('./gradlew'));
  });

  // With the build cache on, Gradle takes the last result of a test task from
  // it instead of running the tests.
  it('runs the JVM tests without the build cache', () => {
    expect(gradleCall('testProdDebugUnitTest')).toBeDefined();
    expect(gradleCall('testProdDebugUnitTest')).not.toContain('--build-cache');
    expect(read('android/gradle.properties')).not.toMatch(
      /^\s*org\.gradle\.caching\s*=\s*true/m,
    );
  });

  it('keeps the signed release free of both caches', () => {
    const release = read('.github/workflows/release.yml');
    expect(release).toContain('./gradlew');
    expect(release).not.toMatch(/--build-cache|ccache/);
  });
});

describe('setup-ccache.sh', () => {
  const version = () =>
    fs.readFileSync(SETUP, 'utf8').match(/^VERSION=(.+)$/m)[1];
  const binary = () => path.join(dir, 'tools', 'ccache', version(), 'ccache');
  const run = (env = {}) => {
    const envFile = path.join(dir, 'github-env');
    fs.writeFileSync(envFile, '');
    const {status} = spawnSync(resolveBash(), [SETUP], {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: slashes(dir),
        GITHUB_ENV: slashes(envFile),
        RUNNER_TEMP: slashes(dir),
        RUNNER_TOOL_CACHE: slashes(path.join(dir, 'tools')),
        ...env,
      },
    });
    const lines = fs.readFileSync(envFile, 'utf8').split('\n').filter(Boolean);
    return {
      status,
      settings: Object.fromEntries(lines.map(line => line.split('='))),
    };
  };

  it('puts ccache in front of both compilers, with a size limit', () => {
    fs.mkdirSync(path.dirname(binary()), {recursive: true});
    fs.writeFileSync(binary(), '#!/usr/bin/env bash\n', {mode: 0o755});
    const {status, settings} = run();
    expect(status).toBe(0);
    expect(settings).toMatchObject({
      CMAKE_C_COMPILER_LAUNCHER: slashes(binary()),
      CMAKE_CXX_COMPILER_LAUNCHER: slashes(binary()),
      CCACHE_MAXSIZE: expect.stringMatching(/^[1-9]\d*G$/),
    });
    // Either one lets 2 checkout folders share a precompiled header, which only
    // works while the other folder still holds the same files.
    expect(settings).not.toHaveProperty('CCACHE_BASEDIR');
    expect(settings).not.toHaveProperty('CCACHE_NOHASHDIR');
  });

  it('builds without ccache when the download is not the pinned file', () => {
    fs.writeFileSync(
      path.join(dir, `ccache-${version()}-darwin.tar.gz`),
      'not ccache',
    );
    const {status, settings} = run({
      CCACHE_DOWNLOAD_FOLDER: pathToFileURL(dir).href,
    });
    expect(status).toBe(0);
    expect(settings).toEqual({});
    expect(fs.existsSync(binary())).toBe(false);
  });
});

describe('trim-gradle-cache.js', () => {
  const cache = () => path.join(dir, 'caches', 'build-cache-1');
  const run = () =>
    spawnSync(process.execPath, [TRIM], {
      encoding: 'utf8',
      env: {
        ...process.env,
        GRADLE_USER_HOME: dir,
        GRADLE_BUILD_CACHE_MAX_MB: '1',
      },
    });
  const add = (name, daysOld) => {
    const file = path.join(cache(), name);
    fs.mkdirSync(cache(), {recursive: true});
    fs.writeFileSync(file, Buffer.alloc(400 * 1024));
    const time = Date.now() / 1000 - daysOld * 24 * 60 * 60;
    fs.utimesSync(file, time, time);
  };

  it('removes the oldest entries until the rest fits', () => {
    const [newest, middle, oldest] = ['a', 'b', 'c'].map(hex => hex.repeat(32));
    add(middle, 2);
    add(oldest, 3);
    add(newest, 1);
    add('build-cache-1.lock', 9);
    expect(run().status).toBe(0);
    expect(fs.readdirSync(cache()).sort()).toEqual(
      [newest, middle, 'build-cache-1.lock'].sort(),
    );
  });

  it('passes on a runner that has no cache yet', () => {
    const {status, stdout} = run();
    expect(status).toBe(0);
    expect(stdout).toContain('0 removed');
  });
});
