/**
 * #303: services.gradle.org answered 1 request with HTTP 502 and the release
 * failed, because the Gradle wrapper downloads its distribution with a single
 * try. scripts/ci/fetch-gradle.sh retries that download on its own, before any
 * build step needs it.
 */
const {spawnSync} = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'ci', 'fetch-gradle.sh');
const WORKFLOWS = path.join(ROOT, '.github', 'workflows');
const CALL = 'run: bash scripts/ci/fetch-gradle.sh';
const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe';
const BASH =
  process.platform === 'win32' && fs.existsSync(GIT_BASH) ? GIT_BASH : 'bash';

// Runs the script against a stand-in gradlew that fails the first `failures`
// calls the way the wrapper did in the failed release.
const run = (failures, env = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-gradle-'));
  fs.writeFileSync(
    path.join(dir, 'gradlew'),
    [
      '#!/usr/bin/env bash',
      'echo "$*" >> calls.txt',
      `if [ "$(wc -l < calls.txt)" -le ${failures} ]; then`,
      '  echo "java.io.IOException: Server returned HTTP response code: 502" >&2',
      '  exit 1',
      'fi',
      'echo "Gradle 9.4.1"',
      '',
    ].join('\n'),
    {mode: 0o755},
  );
  const result = spawnSync(BASH, [SCRIPT], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GRADLE_PROJECT_DIR: dir.replace(/\\/g, '/'),
      GRADLE_FETCH_DELAY_SECONDS: '0',
      ...env,
    },
  });
  const log = path.join(dir, 'calls.txt');
  const calls = fs.existsSync(log)
    ? fs.readFileSync(log, 'utf8').trim().split('\n')
    : [];
  fs.rmSync(dir, {recursive: true, force: true});
  return {status: result.status, output: result.stdout, calls};
};

describe('fetch-gradle.sh', () => {
  it('asks the wrapper once when the download works', () => {
    const {status, calls} = run(0);
    expect(status).toBe(0);
    expect(calls).toEqual(['--no-daemon --version']);
  });

  it('tries again after a failed download', () => {
    const {status, calls, output} = run(2);
    expect(status).toBe(0);
    expect(calls).toHaveLength(3);
    expect(output).not.toContain('::error::');
  });

  it('fails with an error once every try is used', () => {
    const {status, calls, output} = run(99, {GRADLE_FETCH_ATTEMPTS: '3'});
    expect(status).toBe(1);
    expect(calls).toHaveLength(3);
    expect(output).toContain('::error::');
  });
});

describe('workflows that build with Gradle', () => {
  const read = name => fs.readFileSync(path.join(WORKFLOWS, name), 'utf8');
  const gradleWorkflows = fs
    .readdirSync(WORKFLOWS)
    .filter(name => /\.ya?ml$/.test(name) && read(name).includes('./gradlew'));

  it('fetch Gradle with retries before the first build command', () => {
    expect(gradleWorkflows).toEqual(
      expect.arrayContaining(['android-build.yml', 'release.yml']),
    );
    const late = gradleWorkflows.filter(name => {
      const fetch = read(name).indexOf(CALL);
      return fetch === -1 || fetch > read(name).indexOf('./gradlew');
    });
    expect(late).toEqual([]);
  });

  // The release uses its own empty Gradle folder, so a fetch before that is
  // set would fill the wrong one. The signing key comes only afterwards.
  it('fetches into the fresh release folder before the signing key exists', () => {
    const release = read('release.yml');
    const fetch = release.indexOf(CALL);
    expect(fetch).toBeGreaterThan(release.indexOf('GRADLE_USER_HOME='));
    expect(fetch).toBeLessThan(release.indexOf('base64 --decode'));
  });
});
