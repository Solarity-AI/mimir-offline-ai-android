// Guards the product name Mimir (issue #49).
//
// The launcher shows the short name, stores and release notes the full name,
// and no user-visible string calls the app by the upstream name. The upstream
// credit is the one string allowed to name PocketPal AI.
const fs = require('fs');
const path = require('path');
const {buildNotes} = require('../release/nightly');

const ROOT = path.join(__dirname, '..', '..');
const SHORT_NAME = 'Mimir';
const FULL_NAME = 'Mimir · Offline AI';
const UPSTREAM_NAME = /pocket\s*pal/i;
const CREDIT_KEY = 'about.upstreamCredit';
const LOCALES_DIR = 'src/locales';

const read = file => fs.readFileSync(path.join(ROOT, file), 'utf-8');

function stringEntries(value, prefix = '') {
  if (typeof value === 'string') {
    return [[prefix, value]];
  }
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, child]) =>
      stringEntries(child, prefix ? `${prefix}.${key}` : key),
    );
  }
  return [];
}

const upstreamNameKeys = json =>
  stringEntries(json)
    .filter(([key, text]) => key !== CREDIT_KEY && UPSTREAM_NAME.test(text))
    .map(([key]) => key);

describe('product name', () => {
  it('labels the launcher and the React Native display name Mimir', () => {
    const strings = read('android/app/src/main/res/values/strings.xml');
    expect((strings.match(/name="app_name">([^<]+)</) || [])[1]).toBe(
      SHORT_NAME,
    );
    expect(JSON.parse(read('app.json')).displayName).toBe(SHORT_NAME);
  });

  it('uses Mimir in Android build and test output', () => {
    expect(read('android/settings.gradle')).toContain(
      `rootProject.name = '${SHORT_NAME}'`,
    );
    expect(JSON.parse(read('package.json')).name).toBe(
      'mimir-offline-ai-android',
    );
    const e2e = JSON.parse(read('e2e/package.json'));
    expect(e2e.name).toBe('mimir-e2e');
    expect(e2e.description).toContain(SHORT_NAME);
    expect(e2e.description).not.toMatch(UPSTREAM_NAME);
  });

  it('gives the store listing and the release notes the full name', () => {
    expect(read('fastlane/metadata/android/en-US/title.txt').trim()).toBe(
      FULL_NAME,
    );
    expect(buildNotes('v0.1.17', [])).toContain(`# ${FULL_NAME} v0.1.17`);
  });

  it('titles a release with its tag and the Dallas date (#306)', () => {
    expect(read('.github/workflows/release.yml')).toContain(
      '--title "$TAG · $(TZ=America/Chicago date +%F)"',
    );
  });

  it('names the app Mimir in the English strings that name it', () => {
    const en = JSON.parse(read(`${LOCALES_DIR}/en.json`));
    expect(en.onboarding.splash.brand).toBe(SHORT_NAME);
    expect(en.onboarding.screen1.eyebrow).toContain(SHORT_NAME);
    expect(en.about.supportProjectDescription).toContain(SHORT_NAME);
  });

  it('keeps the MIT credit to upstream PocketPal AI', () => {
    const en = JSON.parse(read(`${LOCALES_DIR}/en.json`));
    const credit = CREDIT_KEY.split('.').reduce((node, key) => node[key], en);
    expect(credit).toContain('PocketPal AI');
    expect(credit).toContain('a-ghorbani/pocketpal-ai');
    expect(credit).toContain('MIT');
  });

  it.each(
    fs
      .readdirSync(path.join(ROOT, LOCALES_DIR))
      .filter(file => file.endsWith('.json')),
  )('leaves no user-visible upstream app name in %s', file => {
    const json = JSON.parse(read(`${LOCALES_DIR}/${file}`));
    expect(upstreamNameKeys(json)).toEqual([]);
  });

  it('flags a string that calls the app PocketPal, in any spelling', () => {
    const json = {
      a: {b: 'Welcome to PocketPal'},
      c: ['Pocket Pal needs the camera'],
      d: 'pocketpal is speaking',
      about: {upstreamCredit: 'Built on PocketPal AI'},
      e: 'A friend in your pocket',
    };
    expect(upstreamNameKeys(json)).toEqual(['a.b', 'c.0', 'd']);
  });
});
