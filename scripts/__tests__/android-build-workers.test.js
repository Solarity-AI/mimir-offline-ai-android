/**
 * Guards bounded Gradle, NDK/CMake Ninja, and release-container processor limits
 * so Android builds cannot saturate every CPU core on shared build hosts.
 */
const {spawnSync} = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe';
const BASH =
  process.platform === 'win32'
    ? fs.existsSync(GIT_BASH)
      ? GIT_BASH
      : 'bash'
    : 'bash';

const CONTAINER_ENV_KEYS = [
  'RELEASE_CONTAINER_MAX_CPUS',
  'RELEASE_CONTAINER_MEMORY',
  'RELEASE_CONTAINER_PIDS_LIMIT',
  'GRADLE_MAX_WORKERS',
  'ANDROID_NDK_MAX_JOBS',
  'ANDROID_NDK_LINK_JOBS',
  'CMAKE_BUILD_PARALLEL_LEVEL',
  'DOCKER_BIN',
];

const cleanContainerEnv = (baseEnv, overrides = {}) => {
  const env = {...baseEnv};
  for (const key of CONTAINER_ENV_KEYS) {
    delete env[key];
  }
  return {...env, ...overrides};
};

describe('Android build worker and container processor caps', () => {
  it('sets bounded Gradle and native build worker defaults in android/gradle.properties', () => {
    const props = read('android/gradle.properties');
    const workers = props.match(/^org\.gradle\.workers\.max=(\d+)$/m);
    const compileJobs = props.match(/^mimirNativeBuildJobs=(\d+)$/m);
    const linkJobs = props.match(/^mimirNativeLinkJobs=(\d+)$/m);

    expect(workers).not.toBeNull();
    expect(Number(workers[1])).toBeGreaterThanOrEqual(1);
    expect(Number(workers[1])).toBeLessThanOrEqual(4);

    expect(compileJobs).not.toBeNull();
    expect(Number(compileJobs[1])).toBeGreaterThanOrEqual(1);
    expect(Number(compileJobs[1])).toBeLessThanOrEqual(3);

    expect(linkJobs).not.toBeNull();
    expect(Number(linkJobs[1])).toBe(1);
  });

  it('wires CMake Ninja job pools across Android subprojects in android/build.gradle', () => {
    const gradle = read('android/build.gradle');
    expect(gradle).toContain('CMAKE_JOB_POOLS');
    expect(gradle).toContain('CMAKE_JOB_POOL_COMPILE');
    expect(gradle).toContain('CMAKE_JOB_POOL_LINK');
    expect(gradle).toContain('ANDROID_NDK_MAX_JOBS');
    expect(gradle).toContain('CMAKE_BUILD_PARALLEL_LEVEL');
  });

  it('passes bounded worker flags and native job env vars in Android CI and release workflows', () => {
    for (const name of ['android-build.yml', 'release.yml']) {
      const wf = read(path.join('.github', 'workflows', name));
      expect(wf).toContain('CMAKE_BUILD_PARALLEL_LEVEL');
      expect(wf).toContain('ANDROID_NDK_MAX_JOBS');
      expect(wf).toContain('--max-workers=');
    }
  });

  it('provides a capped release container launcher that enforces CPU, memory and PID limits', () => {
    const scriptPath = path.join(
      ROOT,
      'scripts',
      'ci',
      'run-release-container.sh',
    );
    expect(fs.existsSync(scriptPath)).toBe(true);
    expect(fs.readFileSync(scriptPath).includes(13)).toBe(false);

    const syntax = spawnSync(BASH, ['-n', scriptPath], {encoding: 'utf8'});
    expect(syntax.status).toBe(0);

    const ok = spawnSync(
      BASH,
      [scriptPath, '--dry-run', '--name', 'release-runner', 'ubuntu:22.04'],
      {
        encoding: 'utf8',
        env: cleanContainerEnv(process.env, {DOCKER_BIN: '/usr/bin/docker'}),
      },
    );
    expect(ok.status).toBe(0);
    expect(ok.stdout).toMatch(/--cpus 3\b/);
    expect(ok.stdout).toMatch(/--memory 8g\b/);
    expect(ok.stdout).toMatch(/--pids-limit 1024\b/);
    expect(ok.stdout).toContain('CMAKE_BUILD_PARALLEL_LEVEL=2');
    expect(ok.stdout).toContain('GRADLE_MAX_WORKERS=3');

    const refused = spawnSync(
      BASH,
      [scriptPath, '--dry-run', '--cpus', '6', 'ubuntu:22.04'],
      {
        encoding: 'utf8',
        env: cleanContainerEnv(process.env, {DOCKER_BIN: '/usr/bin/docker'}),
      },
    );
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toMatch(/exceeds|cap|limit/i);
  });

  it('ignores ambient host worker env vars when testing release container defaults', () => {
    const scriptPath = path.join(
      ROOT,
      'scripts',
      'ci',
      'run-release-container.sh',
    );
    const pollutedEnv = {
      ...process.env,
      GRADLE_MAX_WORKERS: '10',
      ANDROID_NDK_MAX_JOBS: '10',
      ANDROID_NDK_LINK_JOBS: '10',
      CMAKE_BUILD_PARALLEL_LEVEL: '10',
      RELEASE_CONTAINER_MAX_CPUS: '10',
      RELEASE_CONTAINER_MEMORY: '32g',
      RELEASE_CONTAINER_PIDS_LIMIT: '4096',
    };
    const isolated = cleanContainerEnv(pollutedEnv, {
      DOCKER_BIN: '/usr/bin/docker',
    });

    const ok = spawnSync(
      BASH,
      [scriptPath, '--dry-run', '--name', 'release-runner', 'ubuntu:22.04'],
      {encoding: 'utf8', env: isolated},
    );
    expect(ok.status).toBe(0);
    expect(ok.stdout).toMatch(/--cpus 3\b/);
    expect(ok.stdout).toMatch(/--memory 8g\b/);
    expect(ok.stdout).toMatch(/--pids-limit 1024\b/);
    expect(ok.stdout).toContain('CMAKE_BUILD_PARALLEL_LEVEL=2');
    expect(ok.stdout).toContain('GRADLE_MAX_WORKERS=3');

    const refused = spawnSync(
      BASH,
      [scriptPath, '--dry-run', '--cpus', '6', 'ubuntu:22.04'],
      {encoding: 'utf8', env: isolated},
    );
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toMatch(/exceeds|cap|limit/i);
  });

  it('pins shell scripts to LF line endings in .gitattributes', () => {
    const gitattributes = read('.gitattributes');
    expect(gitattributes).toMatch(/^\*\.sh\s+text\s+eol=lf$/m);
  });
});
