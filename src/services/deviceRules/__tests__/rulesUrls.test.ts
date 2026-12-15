import {getRulesUrl} from '../rulesUrls';

describe('getRulesUrl', () => {
  it.each(['android', 'ios'] as const)(
    'has no remote rules for %s by default',
    platform => {
      expect(getRulesUrl(platform)).toBeNull();
    },
  );

  it.each([
    ['android', 'https://rules.example/rules.android.v2.json'],
    ['ios', 'https://rules.example/rules.ios.v2.json'],
  ] as const)(
    'points %s at the v2 rules file of a set host',
    (platform, url) => {
      expect(getRulesUrl(platform, 'https://rules.example')).toBe(url);
    },
  );
});
