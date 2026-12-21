const {
  dallasParts,
  nextTag,
  versionFor,
  decide,
  buildNotes,
} = require('../release/nightly');

describe('nightly release rule', () => {
  const base = {
    lastTag: 'v0.1.0-mvp.15',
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
    expect(r).toMatchObject({release: true, tag: 'v0.1.0-mvp.16'});
  });

  it('does not release when main has no commits since the last tag', () => {
    const r = decide({
      ...base,
      commitsSinceLast: 0,
      now: new Date('2026-12-21T06:00:00Z'),
    });
    expect(r.release).toBe(false);
    expect(r.reason).toMatch(/no commits since v0\.1\.0-mvp\.15/);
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
  it('bumps the mvp number and the versionCode', () => {
    expect(nextTag('v0.1.0-mvp.15')).toBe('v0.1.0-mvp.16');
    expect(versionFor('v0.1.0-mvp.14')).toEqual({
      code: 174,
      name: '0.1.0-mvp.14',
    });
    expect(versionFor('v0.1.0-mvp.16').code).toBeGreaterThan(
      versionFor('v0.1.0-mvp.15').code,
    );
    expect(() => nextTag('v1.0.0')).toThrow();
  });

  it('groups merged pull requests as New, Fixed and Changed in plain words', () => {
    const notes = buildNotes('v0.1.0-mvp.16', [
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
});
