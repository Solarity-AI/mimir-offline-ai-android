const {
  dallasParts,
  nextTag,
  versionFor,
  newestRelease,
  previousApk,
  decide,
  buildNotes,
} = require('../release/nightly');

describe('nightly release rule', () => {
  const base = {
    lastTag: 'v0.1.17',
    commitsSinceLast: 2,
    releaseTimes: [],
  };

  it('reads the Dallas day in winter and summer time', () => {
    // 06:00 UTC in December is 00:00 CST.
    expect(dallasParts(new Date('2026-12-21T06:00:00Z'))).toEqual({
      day: '2026-12-21',
      hour: 0,
    });
    // 05:00 UTC in July is 00:00 CDT.
    expect(dallasParts(new Date('2026-07-15T05:00:00Z'))).toEqual({
      day: '2026-07-15',
      hour: 0,
    });
  });

  it('skips the cron that lands on 23:00 Dallas time', () => {
    const r = decide({...base, now: new Date('2026-12-21T05:00:00Z')});
    expect(r.release).toBe(false);
    expect(r.reason).toMatch(/hour is 23/);
  });

  it('releases at 00:00 Dallas when main changed since the last tag', () => {
    const r = decide({...base, now: new Date('2026-12-21T06:00:00Z')});
    expect(r).toMatchObject({release: true, tag: 'v0.1.18'});
  });

  it('does not release when main has no commits since the last tag', () => {
    const r = decide({
      ...base,
      commitsSinceLast: 0,
      now: new Date('2026-12-21T06:00:00Z'),
    });
    expect(r.release).toBe(false);
    expect(r.reason).toMatch(/no commits since v0\.1\.17/);
  });

  it('releases at most once per Dallas day', () => {
    // A release at 00:02 CDT; the 01:00 CDT cron of the same night must skip.
    const r = decide({
      ...base,
      now: new Date('2026-07-15T06:00:00Z'),
      releaseTimes: ['2026-07-15T05:02:00Z'],
    });
    expect(r.release).toBe(false);
    expect(r.reason).toMatch(/already exists for Dallas day 2026-07-15/);
  });

  it('counts a release from the evening before as the day before', () => {
    // 22:40 CST on 20 Dec is a different Dallas day from 00:00 on 21 Dec.
    const r = decide({
      ...base,
      now: new Date('2026-12-21T06:00:00Z'),
      releaseTimes: ['2026-12-21T04:40:00Z'],
    });
    expect(r.release).toBe(true);
  });

  it('still releases when GitHub starts the cron hours late', () => {
    // The 2026-12-21 cron started at 08:46 Dallas and skipped the day.
    const late = new Date('2026-12-21T14:46:49Z');
    expect(decide({...base, now: late}).release).toBe(true);
    expect(
      decide({...base, now: late, releaseTimes: ['2026-12-21T06:31:00Z']})
        .release,
    ).toBe(false);
  });

  it('lets a manual run skip the hour gate but not the 1-per-day rule', () => {
    const now = new Date('2026-12-21T18:00:00Z');
    expect(decide({...base, now, manual: true}).release).toBe(true);
    expect(
      decide({
        ...base,
        now,
        manual: true,
        releaseTimes: ['2026-12-21T06:01:00Z'],
      }).release,
    ).toBe(false);
  });
});

describe('nightly versions and notes', () => {
  it('bumps the patch number and goes on from the old mvp tags', () => {
    expect(nextTag('v0.1.0-mvp.16')).toBe('v0.1.17');
    expect(nextTag('v0.1.17')).toBe('v0.1.18');
    expect(() => nextTag('v0.1.0-preview.2')).toThrow();
  });

  it('keeps the versionCode going up', () => {
    // v0.1.0-mvp.16 shipped with 176.
    expect(versionFor('v0.1.17')).toEqual({code: 177, name: '0.1.17'});
    expect(versionFor('v0.2.0').code).toBeGreaterThan(
      versionFor('v0.1.999').code,
    );
    expect(versionFor('v1.0.0').code).toBeGreaterThan(
      versionFor('v0.99.0').code,
    );
  });

  it('refuses a new release with a label in its tag', () => {
    expect(() => versionFor('v0.1.0-mvp.17')).toThrow();
  });

  it('finds the newest release in an unordered list', () => {
    const list = ['v0.1.0-mvp.8', 'v0.1.17', 'v0.1.0-mvp.16', 'v0.1.9'];
    expect(newestRelease(list.map(tag => ({tag}))).tag).toBe('v0.1.17');
  });

  it('groups merged pull requests as New, Fixed and Changed in plain words', () => {
    const notes = buildNotes('v0.1.17', [
      {
        number: 290,
        title: 'feat: collapse model categories until they are opened (#289)',
      },
      {
        number: 287,
        title: 'fix: stop false memory, date and file-size displays (#286)',
      },
      {number: 295, title: 'chore(ci): nightly release (#291)'},
    ]);
    expect(notes).toContain(
      '## New\n\n- Collapse model categories until they are opened (#290)',
    );
    expect(notes).toContain(
      '## Fixed\n\n- Stop false memory, date and file-size displays (#287)',
    );
    expect(notes).toContain('## Changed\n\n- Nightly release (#295)');
  });

  it('links the previous APK and warns that going back deletes chats', () => {
    const apk =
      'https://github.com/o/r/releases/download/v0.1.21/mimir-v0.1.21-arm64.apk';
    const notes = buildNotes('v0.1.22', [], {tag: 'v0.1.21', apk});
    expect(notes).toContain('## Go back to the previous version');
    expect(notes).toContain(`[Mimir v0.1.21](${apk})`);
    expect(notes).toMatch(
      /Uninstall Mimir first\. \*\*This deletes your chats/,
    );
  });

  it('leaves the way back out when no earlier APK exists', () => {
    expect(buildNotes('v0.1.0', [])).not.toContain('Go back');
  });

  it('goes back to the newest earlier release that phones were offered', () => {
    const release = (tag, extra) => ({
      tag,
      prerelease: false,
      apk: `${tag}.apk`,
      ...extra,
    });
    const list = [
      release('v0.1.9'),
      release('v0.1.22'),
      release('v0.1.21', {prerelease: true}),
      release('v0.1.20', {apk: null}),
      release('v0.1.19'),
    ];
    expect(previousApk(list, 'v0.1.22').tag).toBe('v0.1.19');
    expect(previousApk(list, 'v0.1.9')).toBeUndefined();
  });
});
