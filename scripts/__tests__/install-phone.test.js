/**
 * scripts/install-phone.sh builds the debug app and installs it on 1 phone.
 * The test runs a copy of the script in a temporary project whose adb, npx,
 * node and gradlew only log their arguments, so it needs no SDK and no phone.
 */
const {spawnSync} = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {bashPathList, resolveBash, toBashPath} = require('../lib/bash');

const BASH = resolveBash();
const SCRIPT = path.join(__dirname, '..', 'install-phone.sh');

const ADB = `
case "$1" in
  devices) printf 'List of devices attached\\n%b' "$FAKE_DEVICES" ;;
  shell) printf '%s\\r\\n' "$FAKE_ABI" ;;
  install) echo "$FAKE_INSTALL"; [ "$FAKE_INSTALL" = Success ] ;;
esac`;

let dir;

const stub = (file, name, body = '') => {
  const full = path.join(dir, file);
  fs.mkdirSync(path.dirname(full), {recursive: true});
  fs.writeFileSync(
    full,
    `#!/usr/bin/env bash\necho "${name} [\${ANDROID_SERIAL:-}] $*" >> "$FAKE_LOG"\n${body}\n`,
    {mode: 0o755},
  );
};

const run = (env = {}) => {
  const log = path.join(dir, 'calls.log');
  const result = spawnSync(
    BASH,
    [path.join(dir, 'scripts', 'install-phone.sh')],
    {
      encoding: 'utf8',
      env: {
        PATH: bashPathList([path.join(dir, 'bin'), '/usr/bin:/bin']),
        FAKE_LOG: toBashPath(log),
        FAKE_DEVICES: 'PHONE1\\tdevice\\n',
        FAKE_ABI: 'arm64-v8a',
        FAKE_INSTALL: 'Success',
        ...env,
      },
    },
  );
  const calls = fs.existsSync(log)
    ? fs.readFileSync(log, 'utf8').trim().split('\n')
    : [];
  return {...result, calls};
};

const built = calls => calls.some(call => /^(npx|node|gradlew) /.test(call));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'install-phone-'));
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.copyFileSync(SCRIPT, path.join(dir, 'scripts', 'install-phone.sh'));
  stub('bin/adb', 'adb', ADB);
  stub('bin/npx', 'npx');
  stub('bin/node', 'node');
  stub('android/gradlew', 'gradlew', 'exit "${FAKE_GRADLE_EXIT:-0}"');
});

afterEach(() => fs.rmSync(dir, {recursive: true, force: true}));

describe('install-phone.sh', () => {
  it('installs the packages, builds for the phone and installs the app', () => {
    const {status, stdout, calls} = run();
    expect(calls).toEqual([
      'adb [] devices',
      'adb [PHONE1] shell getprop ro.product.cpu.abi',
      'npx [PHONE1] --yes yarn@1.22.22 install --frozen-lockfile',
      'node [PHONE1] node_modules/llama.rn/install/download-native-artifacts.js',
      'gradlew [PHONE1] assembleProdDebug -PrnllamaBuildFromSource=false -PreactNativeArchitectures=arm64-v8a',
      'adb [PHONE1] install -r android/app/build/outputs/apk/prod/debug/app-prod-debug.apk',
    ]);
    expect(stdout).toContain('OK: Mimir is installed on PHONE1');
    expect(status).toBe(0);
  });

  it('builds for the processor of an emulator', () => {
    const {calls} = run({FAKE_ABI: 'x86_64'});
    expect(calls.join('\n')).toContain('-PreactNativeArchitectures=x86_64');
  });

  it('uses the phone named in ANDROID_SERIAL', () => {
    const {status, calls} = run({
      ANDROID_SERIAL: 'PHONE2',
      FAKE_DEVICES: 'PHONE1\\tdevice\\nPHONE2\\tdevice\\n',
    });
    expect(status).toBe(0);
    expect(calls.every(call => call.includes('[PHONE2]'))).toBe(true);
  });

  it.each([
    ['no phone', {FAKE_DEVICES: ''}, 'no phone is connected'],
    [
      'a phone that has not allowed the computer',
      {FAKE_DEVICES: 'PHONE1\\tunauthorized\\n'},
      'accept the debugging prompt',
    ],
    [
      '2 phones',
      {FAKE_DEVICES: 'PHONE1\\tdevice\\nPHONE2\\tdevice\\n'},
      'Set ANDROID_SERIAL',
    ],
    ['a 32-bit phone', {FAKE_ABI: 'armeabi-v7a'}, "reports 'armeabi-v7a'"],
  ])('stops before the build with %s', (_label, env, message) => {
    const {status, stderr, calls} = run(env);
    expect(stderr).toContain(message);
    expect(status).toBe(1);
    expect(built(calls)).toBe(false);
  });

  it('installs nothing when the build fails', () => {
    const {status, calls} = run({FAKE_GRADLE_EXIT: '1'});
    expect(status).toBe(1);
    expect(calls.join('\n')).not.toContain('install -r');
  });

  it.each([
    ['INSTALL_FAILED_UPDATE_INCOMPATIBLE', 'deletes its chats and settings'],
    ['INSTALL_FAILED_VERSION_DOWNGRADE', 'is newer than this build'],
    ['INSTALL_FAILED_INSUFFICIENT_STORAGE', 'the install failed'],
  ])('explains %s and never uninstalls', (error, message) => {
    const {status, stderr, calls} = run({FAKE_INSTALL: `Failure [${error}]`});
    expect(stderr).toContain(error);
    expect(stderr).toContain(message);
    expect(status).toBe(1);
    expect(calls.join('\n')).not.toContain('uninstall');
  });
});
