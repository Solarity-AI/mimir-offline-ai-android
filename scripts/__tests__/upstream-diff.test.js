const {
  classify,
  pickedFromTrailers,
  pickedFromNotice,
  isPicked,
  toTable,
} = require('../upstream-diff');

describe('upstream-diff classify', () => {
  it.each([
    [['android/app/build.gradle'], 'native'],
    [['ios/Podfile'], 'native'],
    [['patches/llama.rn+0.13.0.patch'], 'native'],
    [['src/services/deviceRules/rules.ts'], 'native'],
    [['src/store/ModelStore.ts', 'src/locales/en.json'], 'js'],
    [
      ['src/components/Foo.tsx', 'android/app/src/main/AndroidManifest.xml'],
      'native',
    ],
    [[], 'js'],
  ])('%j is %s', (files, kind) => {
    expect(classify(files)).toBe(kind);
  });

  it('tags a llama.rn version bump as native', () => {
    const diff = '-    "llama.rn": "0.13.0-rc.11",\n+    "llama.rn": "0.13.0",';
    expect(classify(['package.json', 'yarn.lock'], diff)).toBe('native');
  });

  it('keeps other package.json changes as js', () => {
    const diff = '-    "mobx": "6.13.0",\n+    "mobx": "6.13.1",';
    expect(classify(['package.json'], diff)).toBe('js');
  });

  it('does not treat a path that only contains "android" as native', () => {
    expect(classify(['src/utils/androidHelpers.ts', 'docs/android.md'])).toBe(
      'js',
    );
  });
});

describe('upstream-diff picked commits', () => {
  it('reads cherry-pick trailers', () => {
    const log =
      'fix: a\n\n(cherry picked from commit 703a885fb235db039ba1cabd197d764f9231e6e8)\n\nfeat: b\n';
    expect([...pickedFromTrailers(log)]).toEqual([
      '703a885fb235db039ba1cabd197d764f9231e6e8',
    ]);
  });

  it('reads short SHAs from the NOTICE table', () => {
    const notice =
      '| [1130](x) | `703a885f` | Downloads |\n| [1121](x) | `d6058acc` | CORS |';
    expect([...pickedFromNotice(notice)]).toEqual(['703a885f', 'd6058acc']);
  });

  it('matches a full SHA against a short picked SHA and back', () => {
    const full = '703a885fb235db039ba1cabd197d764f9231e6e8';
    expect(isPicked(full, new Set(['703a885f']))).toBe(true);
    expect(isPicked('703a885f', new Set([full]))).toBe(true);
    expect(isPicked(full, new Set(['d6058acc']))).toBe(false);
  });
});

describe('upstream-diff table', () => {
  it('prints a row per commit and a count line', () => {
    const out = toTable([
      {
        sha: 'a'.repeat(40),
        date: '2026-12-01',
        kind: 'native',
        subject: 'bump llama.rn',
      },
      {
        sha: 'b'.repeat(40),
        date: '2026-12-02',
        kind: 'js',
        subject: 'fix a | b',
      },
    ]);
    expect(out).toContain(
      '| `aaaaaaaa` | 2026-12-01 | native | bump llama.rn |',
    );
    expect(out).toContain('| `bbbbbbbb` | 2026-12-02 | js | fix a \\| b |');
    expect(out).toContain('2 commits: 1 native, 1 js.');
  });

  it('says so when nothing is left', () => {
    expect(toTable([])).toBe('No upstream commits left to pick.\n');
  });
});
