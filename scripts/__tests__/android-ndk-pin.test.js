// Guards Android NDK and build-tools version alignment across all subprojects
// (issues #96, #97, #129).
//
// AGP 9 defaults to NDK 28.x whenever a library subproject omits `ndkVersion`,
// which fails builds on runners with a read-only SDK containing only the
// project-pinned NDK and mixes C++ ABIs across native libraries. The same
// fallback for `buildToolsVersion` made the release build ask the read-only
// runner SDK for unlicensed build-tools 36.0.0 (#129).
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

describe('Android NDK version pin', () => {
  const rootGradle = read('android/build.gradle');
  const readme = read('README.md');

  it('pins a concrete ndkVersion in android/build.gradle matching README.md', () => {
    const match = rootGradle.match(/ndkVersion\s*=\s*["']([^"']+)["']/);
    expect(match).not.toBeNull();
    const pinnedNdk = match[1];
    expect(pinnedNdk).toMatch(/^\d+\.\d+\.\d+$/);
    expect(readme).toContain(`NDK ${pinnedNdk}`);
  });

  it('applies rootProject.ext.ndkVersion to every Android application and library subproject', () => {
    expect(rootGradle).toMatch(/\bsubprojects\s*\{/);
    expect(rootGradle).toMatch(
      /withPlugin\s*\(\s*['"]com\.android\.library['"]/,
    );
    expect(rootGradle).toMatch(
      /withPlugin\s*\(\s*['"]com\.android\.application['"]/,
    );
    expect(rootGradle).toMatch(
      /androidExt\.ndkVersion\s*=\s*rootProject\.ext\.ndkVersion|ndkVersion\s*=\s*rootProject\.ext\.ndkVersion/,
    );
  });

  it('applies rootProject.ext.buildToolsVersion to every Android application and library subproject', () => {
    const match = rootGradle.match(
      /buildToolsVersion\s*=\s*["'](\d+\.\d+\.\d+)["']/,
    );
    expect(match).not.toBeNull();
    expect(rootGradle).toMatch(
      /androidExt\.buildToolsVersion\s*=\s*rootProject\.ext\.buildToolsVersion/,
    );
  });
});
