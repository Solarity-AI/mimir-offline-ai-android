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

  it('runs only from main, in the release environment, on the release runner', () => {
    expect(release).toMatch(/^\s+if: github\.ref == 'refs\/heads\/main'$/m);
    expect(release).toMatch(/^\s+environment: release$/m);
    expect(release).toMatch(
      new RegExp(`^\\s+runs-on: \\[self-hosted, ${RELEASE_LABEL}\\]$`, 'm'),
    );
  });

  it('can only be started by hand', () => {
    const on = release.slice(
      release.indexOf('\non:'),
      release.indexOf('\npermissions:'),
    );
    expect(on).toMatch(/workflow_dispatch:/);
    expect(on).not.toMatch(/pull_request|push:|schedule:|workflow_run:/);
  });

  it('writes the key private and removes it afterwards', () => {
    const write = release.indexOf('base64 --decode');
    expect(write).toBeGreaterThan(-1);
    expect(release.lastIndexOf('umask 077', write)).toBeGreaterThan(-1);
    expect(release).toMatch(
      /if: always\(\)\n\s+run: \|\n\s+rm -f android\/app\/pocketpal-release-key\.keystore/,
    );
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
          line => !/uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40}(\s|$)/.test(line),
        );
      expect({name, unpinned}).toEqual({name, unpinned: []});
    }
  });
});
