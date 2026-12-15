import {Platform} from 'react-native';

// Host of the advisory device rules, one file per platform
// (`rules.<platform>.v2.json`). This build fetches no remote rules: it has no
// rules host of its own and never calls upstream's, so the bundled rules are
// the only source. Set a base URL here to turn the online override on.
const RULES_BASE_URL: string | null = null;

// iPadOS reports as 'ios', so the iOS rules file covers iPad too.
export const getRulesUrl = (
  platform: 'ios' | 'android' = Platform.OS as 'ios' | 'android',
  base: string | null = RULES_BASE_URL,
): string | null => (base ? `${base}/rules.${platform}.v2.json` : null);
