// Guards the fork's Android app id (issue #4).
//
// The fork must install beside upstream PocketPal, so it must never ship
// upstream's id again, and every e2e helper that hardcodes the e2e package
// must follow the id set in android/app/build.gradle.
const {execFileSync} = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const UPSTREAM_ID = 'com.pocketpalai';
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf-8');

const gradle = read('android/app/build.gradle');
const appId = (gradle.match(/applicationId\s+"([^"]+)"/) || [])[1];

describe('fork Android app id', () => {
  it('declares an app id that differs from upstream', () => {
    expect(appId).toBeDefined();
    expect(appId).not.toBe(UPSTREAM_ID);
    expect(appId.startsWith(`${UPSTREAM_ID}.`)).toBe(false);
  });

  it('keeps the e2e flavor suffix so e2e installs beside prod', () => {
    expect(gradle).toMatch(/applicationIdSuffix\s+"\.e2e"/);
  });

  it('leaves no upstream app id in build, release or e2e files', () => {
    // The Kotlin package path com.pocketpalai stays on purpose (huge diff);
    // only literal app ids in these folders are checked.
    let hits = '';
    try {
      hits = execFileSync(
        'git',
        [
          'grep',
          '-n',
          '-E',
          `${UPSTREAM_ID.replace('.', '\\.')}([^.a-zA-Z_]|\\.e2e|$)`,
          '--',
          'android/app/build.gradle',
          'android/fastlane',
          'e2e',
          'src/__automation__',
        ],
        {cwd: ROOT, encoding: 'utf-8'},
      );
    } catch (error) {
      // git grep exits 1 when nothing matches: that is the passing case.
      if (error.status !== 1) {
        throw error;
      }
    }
    expect(hits).toBe('');
  });

  it('points every hardcoded e2e package at the gradle app id', () => {
    const files = [
      'e2e/wdio.android.conf.ts',
      'e2e/wdio.android.local.conf.ts',
      'e2e/helpers/bench-runner.ts',
      'e2e/helpers/iap-actions.ts',
      'e2e/scripts/build-bench-config.ts',
    ];
    for (const file of files) {
      expect(read(file)).toContain(`'${appId}.e2e'`);
    }
  });

  it('keeps the display name separate from the React Native component name', () => {
    // MainActivity.getMainComponentName() and index.js register "PocketPal";
    // only displayName may change.
    const appJson = JSON.parse(read('app.json'));
    expect(appJson.name).toBe('PocketPal');
    const strings = read('android/app/src/main/res/values/strings.xml');
    const label = (strings.match(/name="app_name">([^<]+)</) || [])[1];
    expect(label).toBe(appJson.displayName);
  });
});
