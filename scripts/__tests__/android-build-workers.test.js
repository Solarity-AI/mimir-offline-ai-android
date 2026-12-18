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
  'RELEASE_CONTAINER_DEFAULT_CPUS',
  'RELEASE_CONTAINER_MAX_CPUS',
  'RELEASE_CONTAINER_MEMORY',
  'RELEASE_CONTAINER_PIDS_LIMIT',
  'GRADLE_MAX_WORKERS',
  'ANDROID_NDK_MAX_JOBS',
  'ANDROID_NDK_LINK_JOBS',
  'CMAKE_BUILD_PARALLEL_LEVEL',
  'METRO_MAX_WORKERS',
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

  it('uses fallback defaults instead of overriding host worker env vars in Android workflows', () => {
    for (const name of ['android-build.yml', 'release.yml']) {
      const wf = read(path.join('.github', 'workflows', name));
      expect(wf).not.toMatch(/^\s+ANDROID_NDK_MAX_JOBS:\s*/m);
      expect(wf).not.toMatch(/^\s+ANDROID_NDK_LINK_JOBS:\s*/m);
      expect(wf).not.toMatch(/^\s+CMAKE_BUILD_PARALLEL_LEVEL:\s*/m);
      expect(wf).toContain('ANDROID_NDK_MAX_JOBS="${ANDROID_NDK_MAX_JOBS:-2}"');
      expect(wf).toContain(
        'ANDROID_NDK_LINK_JOBS="${ANDROID_NDK_LINK_JOBS:-1}"',
      );
      expect(wf).toContain(
        'CMAKE_BUILD_PARALLEL_LEVEL="${CMAKE_BUILD_PARALLEL_LEVEL:-$ANDROID_NDK_MAX_JOBS}"',
      );
      expect(wf).toContain('--max-workers="${GRADLE_MAX_WORKERS:-3}"');
    }
  });

  it('honors requested and host parallelism in run-release-container.sh while keeping memory and PID safeguards', () => {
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

    const defaults = spawnSync(
      BASH,
      [scriptPath, '--dry-run', '--name', 'release-runner', 'ubuntu:22.04'],
      {
        encoding: 'utf8',
        env: cleanContainerEnv(process.env, {DOCKER_BIN: '/usr/bin/docker'}),
      },
    );
    expect(defaults.status).toBe(0);
    expect(defaults.stdout).toMatch(/--cpus 3\b/);
    expect(defaults.stdout).toMatch(/--memory 8g\b/);
    expect(defaults.stdout).toMatch(/--pids-limit 1024\b/);
    expect(defaults.stdout).toContain('CMAKE_BUILD_PARALLEL_LEVEL=2');
    expect(defaults.stdout).toContain('GRADLE_MAX_WORKERS=3');
    // #276: Metro's pool follows host cores, not --cpus; keep it at 1.
    expect(defaults.stdout).toContain('METRO_MAX_WORKERS=1');

    const tenCores = spawnSync(
      BASH,
      [scriptPath, '--dry-run', '--cpus', '10', 'ubuntu:22.04'],
      {
        encoding: 'utf8',
        env: cleanContainerEnv(process.env, {DOCKER_BIN: '/usr/bin/docker'}),
      },
    );
    expect(tenCores.status).toBe(0);
    expect(tenCores.stdout).toMatch(/--cpus 10\b/);
    expect(tenCores.stdout).toMatch(/--memory 8g\b/);
    expect(tenCores.stdout).toMatch(/--pids-limit 1024\b/);

    const hostOverrides = spawnSync(
      BASH,
      [scriptPath, '--dry-run', 'ubuntu:22.04'],
      {
        encoding: 'utf8',
        env: cleanContainerEnv(process.env, {
          DOCKER_BIN: '/usr/bin/docker',
          RELEASE_CONTAINER_MAX_CPUS: '10',
          GRADLE_MAX_WORKERS: '10',
          ANDROID_NDK_MAX_JOBS: '10',
          ANDROID_NDK_LINK_JOBS: '4',
          CMAKE_BUILD_PARALLEL_LEVEL: '8',
          METRO_MAX_WORKERS: '3',
        }),
      },
    );
    expect(hostOverrides.status).toBe(0);
    expect(hostOverrides.stdout).toMatch(/--cpus 10\b/);
    expect(hostOverrides.stdout).toMatch(/--memory 8g\b/);
    expect(hostOverrides.stdout).toMatch(/--pids-limit 1024\b/);
    expect(hostOverrides.stdout).toContain('GRADLE_MAX_WORKERS=10');
    expect(hostOverrides.stdout).toContain('ANDROID_NDK_MAX_JOBS=10');
    expect(hostOverrides.stdout).toContain('ANDROID_NDK_LINK_JOBS=4');
    expect(hostOverrides.stdout).toContain('CMAKE_BUILD_PARALLEL_LEVEL=8');
    expect(hostOverrides.stdout).toContain('METRO_MAX_WORKERS=3');

    const capped = spawnSync(
      BASH,
      [scriptPath, '--dry-run', '--cpus', '6', 'ubuntu:22.04'],
      {
        encoding: 'utf8',
        env: cleanContainerEnv(process.env, {
          DOCKER_BIN: '/usr/bin/docker',
          RELEASE_CONTAINER_MAX_CPUS: '3',
        }),
      },
    );
    expect(capped.status).not.toBe(0);
    expect(capped.stderr).toMatch(/exceeds|cap|limit/i);

    for (const bad of ['0', '-2', 'abc']) {
      const invalid = spawnSync(
        BASH,
        [scriptPath, '--dry-run', '--cpus', bad, 'ubuntu:22.04'],
        {
          encoding: 'utf8',
          env: cleanContainerEnv(process.env, {DOCKER_BIN: '/usr/bin/docker'}),
        },
      );
      expect(invalid.status).not.toBe(0);
    }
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
      RELEASE_CONTAINER_DEFAULT_CPUS: '10',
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

    const capped = spawnSync(
      BASH,
      [scriptPath, '--dry-run', '--cpus', '6', 'ubuntu:22.04'],
      {
        encoding: 'utf8',
        env: {...isolated, RELEASE_CONTAINER_MAX_CPUS: '3'},
      },
    );
    expect(capped.status).not.toBe(0);
    expect(capped.stderr).toMatch(/exceeds|cap|limit/i);
  });

  it('pins shell scripts to LF line endings in .gitattributes', () => {
    const gitattributes = read('.gitattributes');
    expect(gitattributes).toMatch(/^\*\.sh\s+text\s+eol=lf$/m);
  });
});
