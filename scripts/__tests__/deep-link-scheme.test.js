// Mimir installs next to PocketPal, so it must not claim PocketPal's links
// (issue #550).
const fs = require('fs');
const path = require('path');

const manifest = fs.readFileSync(
  path.join(__dirname, '../../android/app/src/main/AndroidManifest.xml'),
  'utf-8',
);

describe('Android deep link scheme', () => {
  it('opens links with its own scheme and never the PocketPal one', () => {
    const links = (
      manifest.match(/<intent-filter[\s\S]*?<\/intent-filter>/g) || []
    )
      .filter(filter => filter.includes('android.intent.category.BROWSABLE'))
      .flatMap(filter => filter.match(/<data\b[^>]*>/g) || []);

    expect(links).toEqual([
      '<data android:scheme="mimir" android:host="hub" />',
    ]);
    expect(manifest).not.toContain('android:scheme="pocketpal"');
  });
});
