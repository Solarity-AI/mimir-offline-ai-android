/**
 * Every Android build compiled all C++ and Kotlin and transformed all JavaScript
 * again: the checkout wipes the build folders and no cache was on. The results
 * now stay on the runner's disk. These tests guard that only the debug build
 * uses them, that the JVM tests still run every time, and that no cache can
 * fail a build, hand out an old result or fill the disk.
 */
const {spawnSync} = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {pathToFileURL} = require('url');
const metroCache = require('metro-cache');
const metroKeptCache = require('../ci/metro-kept-cache');
const {resolveBash} = require('../lib/bash');

const ROOT = path.join(__dirname, '..', '..');
const SETUP = path.join(ROOT, 'scripts', 'ci', 'setup-ccache.sh');
const TRIM = path.join(ROOT, 'scripts', 'ci', 'trim-build-caches.js');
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

  it('keeps the transformed JavaScript for the APK only', () => {
    const lines = workflow.split('\n').map(line => line.trim());
    const set = lines.indexOf('export METRO_KEPT_CACHE="$HOME/.cache/metro"');
    expect(set).toBeGreaterThan(-1);
    expect(lines[set + 1]).toMatch(/^\.\/gradlew .* assembleProdDebug$/);
    expect(workflow.match(/METRO_KEPT_CACHE/g)).toHaveLength(1);
  });

  // The packer holds the whole APK in memory. With the 2 GB of
  // gradle.properties, 2 of the 1st 10 builds with these caches ran out of it.
  // A higher limit alone (-Xmx) did not help: Java had only grown to 1.5 GB by
  // then and was as full as before, so it has to start with all of it (-Xms).
  it('gives the APK build 4 GB of Java memory from the start', () => {
    const [, options] = gradleCall('assembleProdDebug').match(
      / -Dorg\.gradle\.jvmargs="([^"]+)" /,
    );
    const [start, limit, ...rest] = options.split(' ');
    expect([start, limit]).toEqual(['-Xms4096m', '-Xmx4096m']);
    // The flag replaces the whole line of gradle.properties, this limit too.
    expect(read('android/gradle.properties')).toContain(` ${rest.join(' ')}\n`);
  });

  it('sets up the caches before the build', () => {
    const setup = workflow.indexOf('bash scripts/ci/setup-ccache.sh');
    const trim = workflow.indexOf('node scripts/ci/trim-build-caches.js');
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

  it('keeps the signed release free of all 3 caches', () => {
    const release = read('.github/workflows/release.yml');
    expect(release).toContain('./gradlew');
    expect(release).not.toMatch(/--build-cache|ccache|METRO_KEPT_CACHE/);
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

describe('metro-kept-cache.js', () => {
  const KEY = Buffer.from('0123456789abcdef', 'hex');
  const store = () =>
    metroKeptCache(path.join(dir, 'kept'), ROOT).cacheStores(metroCache)[0];
  const project = () => {
    fs.mkdirSync(path.join(dir, 'patches'), {recursive: true});
    for (const file of [
      'babel.config.js',
      'metro.config.js',
      'package.json',
      'yarn.lock',
      '.svgrrc',
      'patches/a.patch',
    ]) {
      fs.writeFileSync(path.join(dir, file), file);
    }
  };
  const version = () => metroKeptCache('unused', dir).cacheVersion;

  // Metro empties its stores in every Gradle build (--reset-cache).
  it('still has a transformed file after Metro emptied its stores', async () => {
    await store().set(KEY, {code: 'kept'});
    store().clear();
    expect(await store().get(KEY)).toEqual({code: 'kept'});
  });

  it('transforms again what it cannot read', async () => {
    fs.mkdirSync(path.join(dir, 'kept', '01', '23456789abcdef'), {
      recursive: true,
    });
    expect(await store().get(KEY)).toBeNull();
  });

  it.each([
    'babel.config.js',
    'metro.config.js',
    'package.json',
    'yarn.lock',
    '.svgrrc',
    'svgr.config.js',
    'patches/a.patch',
    'patches/new.patch',
  ])('finds no old result after a change to %s', file => {
    project();
    const before = version();
    expect(version()).toBe(before);
    fs.appendFileSync(path.join(dir, file), ' changed');
    expect(version()).not.toBe(before);
  });

  it('is off unless a build asks for it', () => {
    const versionOf = env =>
      spawnSync(
        process.execPath,
        ['-p', "require('./metro.config.js').cacheVersion"],
        {cwd: ROOT, encoding: 'utf8', env: {...process.env, ...env}},
      ).stdout.trim();
    expect(versionOf({METRO_KEPT_CACHE: ''})).toBe('1.0');
    expect(versionOf({METRO_KEPT_CACHE: dir})).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('trim-build-caches.js', () => {
  const run = () =>
    spawnSync(process.execPath, [TRIM], {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: dir,
        USERPROFILE: dir,
        GRADLE_USER_HOME: '',
        GRADLE_BUILD_CACHE_MAX_MB: '1',
        METRO_KEPT_CACHE_MAX_MB: '1',
      },
    });
  const add = (file, daysOld) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), {recursive: true});
    fs.writeFileSync(path.join(dir, file), Buffer.alloc(400 * 1024));
    const time = Date.now() / 1000 - daysOld * 24 * 60 * 60;
    fs.utimesSync(path.join(dir, file), time, time);
  };
  const has = file => fs.existsSync(path.join(dir, file));

  it.each([
    ['Gradle', '.gradle/caches/build-cache-1', key => key],
    // The folder android-build.yml passes to Metro.
    ['Metro', '.cache/metro', key => `${key.slice(0, 2)}/${key.slice(2)}`],
  ])('removes the oldest %s entries until the rest fits', (_, folder, name) => {
    const [newest, middle, oldest] = ['a', 'b', 'c'].map(
      hex => `${folder}/${name(hex.repeat(32))}`,
    );
    add(middle, 2);
    add(oldest, 3);
    add(newest, 1);
    add(`${folder}/build-cache-1.lock`, 9);
    expect(run().status).toBe(0);
    expect([newest, middle, oldest].map(has)).toEqual([true, true, false]);
    expect(has(`${folder}/build-cache-1.lock`)).toBe(true);
  });

  it('passes on a runner that has no cache yet', () => {
    const {status, stdout} = run();
    expect(status).toBe(0);
    expect(stdout.match(/ 0 entries, .* 0 removed\./g)).toHaveLength(2);
  });
});
