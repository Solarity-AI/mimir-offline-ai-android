/**
 * Guards the signed release path: the signing key may only reach the
 * release job, from main, on the dedicated release runner.
 */
const fs = require('fs');
const path = require('path');

const WORKFLOWS = path.join(__dirname, '..', '..', '.github', 'workflows');
const RELEASE_LABEL = 'pocketpal-release';

const workflowFiles = () =>
  fs
    .readdirSync(WORKFLOWS)
    .filter(name => name.endsWith('.yml') || name.endsWith('.yaml'));

const read = name => fs.readFileSync(path.join(WORKFLOWS, name), 'utf8');

describe('release workflow', () => {
  const release = read('release.yml');

  // #291: the release job runs on a GitHub-hosted runner, a fresh single-use
  // VM per job, so the nightly release needs nobody to register a runner.
  it('runs only from main, in the release environment, on a fresh hosted runner', () => {
    expect(release).toMatch(/^\s+if: github\.ref == 'refs\/heads\/main'$/m);
    expect(release).toMatch(/^\s+environment: release$/m);
    expect(release).toMatch(/^\s+runs-on: ubuntu-latest$/m);
  });

  it('starts only by hand or from the nightly release workflow', () => {
    const on = release.slice(
      release.indexOf('\non:'),
      release.indexOf('\npermissions:'),
    );
    expect(on).toMatch(/workflow_dispatch:/);
    expect(on).toMatch(/workflow_call:/);
    expect(on).not.toMatch(/pull_request|push:|schedule:|workflow_run:/);
    const callers = workflowFiles().filter(n =>
      read(n).includes('uses: ./.github/workflows/release.yml'),
    );
    expect(callers).toEqual(['nightly-release.yml']);
  });

  // #309: a workflow called with `uses:` gets no secrets, not even those of the
  // environment its own job names, unless the calling job inherits them.
  it('inherits secrets wherever a called workflow reads them', () => {
    const calls = workflowFiles().flatMap(name =>
      read(name)
        .split(/\n(?= {2}[\w-]+:\n)/)
        .map(job => ({
          job,
          called: /uses: \.\/\.github\/workflows\/(\S+)/.exec(job),
        }))
        .filter(({called}) => called)
        .filter(({called}) => /secrets\.(?!GITHUB_TOKEN)/.test(read(called[1])))
        .map(({job, called}) => ({
          name,
          called: called[1],
          inherits: /^ {4}secrets: inherit$/m.test(job),
        })),
    );
    expect(calls).toEqual([
      {name: 'nightly-release.yml', called: 'release.yml', inherits: true},
    ]);
  });

  it('runs lint, typecheck and unit tests before the key is written', () => {
    const checks = release.indexOf('yarn lint && yarn typecheck && yarn test');
    expect(checks).toBeGreaterThan(-1);
    expect(checks).toBeLessThan(release.indexOf('base64 --decode'));
  });

  it('writes the key private and removes it afterwards', () => {
    const write = release.indexOf('base64 --decode');
    expect(write).toBeGreaterThan(-1);
    expect(release.lastIndexOf('umask 077', write)).toBeGreaterThan(-1);
    expect(release).toMatch(
      /if: always\(\)\n\s+run: \|\n\s+rm -f android\/app\/pocketpal-release-key\.keystore/,
    );
  });

  // #130: Metro ran out of V8 heap transforming a large dependency inside
  // the 8g release container, failing the build after more than an hour.
  it('gives the JS bundle step a larger Node heap', () => {
    const build = release.slice(
      release.indexOf('- name: Build the release APK'),
      release.indexOf('- name: Remove the signing key'),
    );
    expect(build).toContain(
      'export NODE_OPTIONS="--max-old-space-size=${RELEASE_NODE_HEAP_MB:-4096} ${NODE_OPTIONS:-}"',
    );
    expect(build.indexOf('NODE_OPTIONS')).toBeLessThan(
      build.indexOf('./gradlew'),
    );
  });

  // #276: every Metro transform worker inherited the 4 GB heap ceiling and
  // Metro sized its pool from the host's cores, so the 8g release container
  // SIGKILLed the bundle step (exit 137) after a 50-minute build.
  it('caps Metro transform workers before the bundle runs', () => {
    const build = release.slice(
      release.indexOf('- name: Build the release APK'),
      release.indexOf('- name: Remove the signing key'),
    );
    expect(build).toContain(
      'export METRO_MAX_WORKERS="${METRO_MAX_WORKERS:-1}"',
    );
    expect(build.indexOf('METRO_MAX_WORKERS')).toBeLessThan(
      build.indexOf('./gradlew'),
    );
  });

  // #130: React Native ships hermesc only for Linux x86_64, macOS and
  // Windows; an arm64 Linux runner failed with "OS not recognized" after
  // a 90-minute native build. The host check fails in seconds instead.
  it('checks the build host before installing or writing the key', () => {
    const check = release.indexOf('- name: Check the build host');
    expect(check).toBeGreaterThan(-1);
    const step = release.slice(
      check,
      release.indexOf('\n      - name:', check + 1),
    );
    expect(step).toMatch(/uname -s/);
    expect(step).toMatch(/uname -m/);
    expect(step).toMatch(/Linux:x86_64\|Linux:amd64\|Darwin:\*/);
    expect(check).toBeLessThan(release.indexOf('yarn install'));
    expect(check).toBeLessThan(release.indexOf('base64 --decode'));
  });

  // #304: every release had been a pre-release, so the repo had no Latest
  // release. A release from main is real and Latest unless asked otherwise.
  it('publishes a real Latest release by default, a pre-release only when asked', () => {
    const inputs = release.slice(
      release.indexOf('\non:'),
      release.indexOf('\npermissions:'),
    );
    const defaults = [
      ...inputs.matchAll(/prerelease:\n(?:\s+\w+:.*\n)*?\s+default: (\w+)/g),
    ].map(m => m[1]);
    expect(defaults).toEqual(['false', 'false']);
    const nightly = read('nightly-release.yml');
    expect(nightly).not.toMatch(/prerelease: true/);
    const publish = release.slice(
      release.indexOf('- name: Publish the release'),
    );
    expect(publish).toMatch(/--latest\b/);
    expect(publish).toMatch(/--prerelease --latest=false/);
  });

  it('is the only workflow that uses the release runner or release secrets', () => {
    for (const name of workflowFiles().filter(n => n !== 'release.yml')) {
      const text = read(name);
      expect({name, usesLabel: text.includes(RELEASE_LABEL)}).toEqual({
        name,
        usesLabel: false,
      });
      expect({name, usesSecret: /secrets\.RELEASE_/.test(text)}).toEqual({
        name,
        usesSecret: false,
      });
      expect({
        name,
        usesEnv: /^\s+environment:\s*release\b/m.test(text),
      }).toEqual({
        name,
        usesEnv: false,
      });
    }
  });

  it('never leaves a token in .git/config after checkout', () => {
    for (const name of workflowFiles()) {
      const text = read(name);
      const checkouts = text.split('uses: actions/checkout@').slice(1);
      for (const step of checkouts) {
        const block = step.split(/\n\s+- (name|uses):/)[0];
        expect({
          name,
          persists: !/persist-credentials: false/.test(block),
        }).toEqual({
          name,
          persists: false,
        });
      }
    }
  });

  it('pins every action to a full commit SHA', () => {
    for (const name of workflowFiles()) {
      const unpinned = read(name)
        .split('\n')
        .filter(line => /^\s+(- )?uses: /.test(line))
        .filter(
          line =>
            // A workflow in this repository (./.github/...) needs no pin.
            !/uses: \.\/\.github\//.test(line) &&
            !/uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40}(\s|$)/.test(line),
        );
      expect({name, unpinned}).toEqual({name, unpinned: []});
    }
  });
});
