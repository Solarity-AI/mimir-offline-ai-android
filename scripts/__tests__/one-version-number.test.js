/**
 * The app has 1 version number in the source: the one in package.json. A
 * release tag overrides it; no other file may keep a copy that falls behind
 * (#567).
 */
const {execFileSync} = require('child_process');
const fs = require('fs');
const path = require('path');

const {versionFor} = require('../release/nightly');

const root = path.join(__dirname, '..', '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const {version} = JSON.parse(read('package.json'));

describe('one version number', () => {
  it("is the fork's own version, not the one of upstream", () => {
    expect(read('NOTICE.md')).not.toContain(`\`v${version}\``);
  });

  it('is the only version the Android build knows', () => {
    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain('apply from: "version.gradle"');
    expect(gradle).toMatch(/versionCode\(mimirVersion\.code\)/);
    expect(gradle).toMatch(/versionName\(mimirVersion\.name\)/);
    expect(read('android/app/version.gradle')).not.toMatch(/\d+\.\d+\.\d+/);
  });

  it('gives a local build the name and code of its release tag', () => {
    const out = execFileSync(
      'node',
      ['scripts/release/nightly.js', 'version', `v${version}`],
      {cwd: root, encoding: 'utf8'},
    );
    const {code, name} = versionFor(`v${version}`);
    expect(name).toBe(version);
    expect(out).toBe(`code=${code}\nname=${name}\n`);
  });

  it('is the same in the .version file', () => {
    expect(read('.version').trim()).toBe(version);
  });
});
