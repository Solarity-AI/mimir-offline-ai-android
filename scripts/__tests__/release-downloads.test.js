const {allReleases, countDownloads, toChart} = require('../release/downloads');

const asset = (name, download_count) => ({name, download_count});
const release = (tag_name, published_at, assets, draft = false) => ({
  tag_name,
  published_at,
  assets,
  draft,
});

describe('countDownloads', () => {
  it('counts the APK and not its checksum file', () => {
    expect(
      countDownloads([
        release('v0.1.2', '2026-12-30T13:08:51Z', [
          asset('mimir-v0.1.2-arm64.apk', 7),
          asset('mimir-v0.1.2-arm64.apk.sha256', 4),
        ]),
      ]),
    ).toEqual([{tag: 'v0.1.2', day: '2026-12-30', downloads: 7}]);
  });

  it('sorts by publish time and leaves out drafts and releases without an APK', () => {
    const rows = countDownloads([
      release('v0.1.1', '2026-12-29T10:00:00Z', [asset('a.apk', 1)]),
      release('v0.1.4', null, [asset('d.apk', 9)], true),
      release('v0.1.3', '2026-12-31T10:00:00Z', [asset('notes.txt', 5)]),
      release('v0.1.2', '2026-12-30T10:00:00Z', [asset('b.apk', 2)]),
    ]);
    expect(rows.map(r => r.tag)).toEqual(['v0.1.2', 'v0.1.1']);
  });
});

describe('toChart', () => {
  it('draws each bar next to the largest count, and adds the total', () => {
    const chart = toChart([
      {tag: 'v3', day: '2026-12-31', downloads: 0},
      {tag: 'v2', day: '2026-12-30', downloads: 1},
      {tag: 'v1', day: '2026-12-29', downloads: 100},
    ]);
    expect(chart).toContain('| v3 | 2026-12-31 | 0 |  |\n');
    expect(chart).toContain('| v2 | 2026-12-30 | 1 | █ |\n');
    expect(chart).toContain(`| v1 | 2026-12-29 | 100 | ${'█'.repeat(30)} |\n`);
    expect(chart).toContain('Total: 101 APK downloads of 3 releases.');
  });

  it('works before anyone downloaded a release, and without a release', () => {
    expect(toChart([{tag: 'v1', day: '2026-12-29', downloads: 0}])).toContain(
      '| v1 | 2026-12-29 | 0 |  |',
    );
    expect(toChart([])).toBe('No published release has an APK.\n');
  });
});

describe('allReleases', () => {
  it('reads on after a full page and stops at a short one', () => {
    const pages = [Array(100).fill('a'), Array(100).fill('b'), ['c']];
    const readPage = jest.fn(page => pages[page - 1]);
    expect(allReleases(readPage)).toHaveLength(201);
    expect(readPage.mock.calls).toEqual([[1], [2], [3]]);
  });
});
