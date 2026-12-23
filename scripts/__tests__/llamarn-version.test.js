// A llama.rn bump touches 3 places: package.json, yarn.lock and the name of the
// patch file. patch-package reads the version from that name, and a patch that
// belongs to another version stops the install (scripts/postinstall.sh).
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

const LOCK_ENTRY =
  /^llama\.rn@(\S+):\r?\n {2}version "(\S+)"\r?\n {2}resolved "\S+\/llama\.rn-(\S+)\.tgz#[0-9a-f]{40}"\r?\n {2}integrity sha512-\S+$/m;
const PATCH_NAME = /^llama\.rn\+(.+)\.patch$/;

/** Every place that names a llama.rn version, with the versions it names. */
function versionsByPlace({packageJson, yarnLock, patchNames}) {
  const lockEntry = LOCK_ENTRY.exec(yarnLock);
  return {
    'package.json': [JSON.parse(packageJson).dependencies['llama.rn']],
    'yarn.lock': lockEntry ? [...new Set(lockEntry.slice(1))] : [],
    patches: patchNames
      .map(name => PATCH_NAME.exec(name)?.[1])
      .filter(version => version !== undefined),
  };
}

const sources = version => ({
  packageJson: JSON.stringify({dependencies: {'llama.rn': version}}),
  yarnLock: [
    'lines-and-columns@^1.1.6:',
    '  version "1.2.4"',
    '',
    `llama.rn@${version}:`,
    `  version "${version}"`,
    `  resolved "https://registry.yarnpkg.com/llama.rn/-/llama.rn-${version}.tgz#${'0'.repeat(40)}"`,
    '  integrity sha512-AAAA==',
    '',
  ].join('\n'),
  patchNames: ['whisper.rn+0.7.4.patch', `llama.rn+${version}.patch`],
});

describe('llama.rn version', () => {
  it('is the same in package.json, yarn.lock and the patch file name', () => {
    const versions = versionsByPlace({
      packageJson: read('package.json'),
      yarnLock: read('yarn.lock'),
      patchNames: fs.readdirSync(path.join(ROOT, 'patches')),
    });
    const [pinned] = versions['package.json'];

    expect(pinned).toMatch(/^\d+\.\d+\.\d+(?:-[\w.]+)?$/);
    expect(versions).toEqual({
      'package.json': [pinned],
      'yarn.lock': [pinned],
      patches: [pinned],
    });
  });
});

describe('versionsByPlace', () => {
  it('reads 1 version from every place', () => {
    expect(versionsByPlace(sources('0.13.0'))).toEqual({
      'package.json': ['0.13.0'],
      'yarn.lock': ['0.13.0'],
      patches: ['0.13.0'],
    });
  });

  it.each([
    ['package.json', 'packageJson'],
    ['yarn.lock', 'yarnLock'],
    ['patches', 'patchNames'],
  ])('shows the place a bump missed: %s', (place, source) => {
    const versions = versionsByPlace({
      ...sources('0.13.0'),
      [source]: sources('0.13.0-rc.11')[source],
    });
    const behind = Object.keys(versions).filter(
      key => versions[key].join() !== '0.13.0',
    );
    expect(behind).toEqual([place]);
  });

  it('reads a second patch file and a missing or half-edited lock entry', () => {
    const {patchNames, yarnLock} = sources('0.13.0');
    expect(
      versionsByPlace({
        ...sources('0.13.0'),
        patchNames: [...patchNames, 'llama.rn+0.13.0-rc.11.patch'],
      }).patches,
    ).toEqual(['0.13.0', '0.13.0-rc.11']);
    expect(
      versionsByPlace({...sources('0.13.0'), yarnLock: ''})['yarn.lock'],
    ).toEqual([]);
    expect(
      versionsByPlace({
        ...sources('0.13.0'),
        yarnLock: yarnLock.replace('rn-0.13.0.tgz', 'rn-0.13.0-rc.11.tgz'),
      })['yarn.lock'],
    ).toEqual(['0.13.0', '0.13.0-rc.11']);
  });
});
