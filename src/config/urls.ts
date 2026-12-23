// The official Hugging Face origin. Model data (stored download URLs, built-in
// and onboarding models, device rules) always keeps this origin; requests are
// moved onto the configured base only when they are sent.
export const HF_DOMAIN = 'https://huggingface.co';
const HF_HOST = 'huggingface.co';

export const REPO_URL = 'https://github.com/a-ghorbani/pocketpal-ai';
export const APPLE_MEDIA_TERMS_URL =
  'https://www.apple.com/legal/internet-services/itunes/us/terms.html';

export type HfBaseUrlError = 'notHttps' | 'credentials' | 'invalid';

export type HfBaseUrlResult =
  | {ok: true; value: string}
  | {ok: false; error: HfBaseUrlError};

/**
 * Validates a Hugging Face base URL (the official site or a mirror).
 * Empty input means the default. Only https, no user name or password, no
 * query or fragment; a path prefix is kept and the trailing slash dropped.
 */
export const normalizeHfBaseUrl = (
  input: string | null | undefined,
): HfBaseUrlResult => {
  const raw = (input ?? '').trim();
  if (!raw) {
    return {ok: true, value: HF_DOMAIN};
  }
  const scheme = raw.match(/^([a-z][a-z0-9+.-]*):\/\//i);
  if (!scheme) {
    return {ok: false, error: 'invalid'};
  }
  if (scheme[1].toLowerCase() !== 'https') {
    return {ok: false, error: 'notHttps'};
  }
  // Checked on the raw text too, so credentials are refused even where the
  // URL parser does not expose them.
  const authority = raw.slice(scheme[0].length).split(/[/?#]/)[0];
  if (authority.includes('@')) {
    return {ok: false, error: 'credentials'};
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return {ok: false, error: 'invalid'};
  }
  if (parsed.username || parsed.password) {
    return {ok: false, error: 'credentials'};
  }
  if (!parsed.hostname || parsed.search || parsed.hash || /[?#]/.test(raw)) {
    return {ok: false, error: 'invalid'};
  }
  const path = parsed.pathname.replace(/\/+$/, '');
  return {
    ok: true,
    value: `https://${parsed.host.toLowerCase()}${path}`,
  };
};

let hfBaseUrl = HF_DOMAIN;

/** The base every Hugging Face request is sent to. */
export const getHfBaseUrl = (): string => hfBaseUrl;

/** Sets the base; an invalid value falls back to the official site. */
export const setHfBaseUrl = (input: string | null | undefined): string => {
  const result = normalizeHfBaseUrl(input);
  hfBaseUrl = result.ok ? result.value : HF_DOMAIN;
  return hfBaseUrl;
};

/** True when requests go to the official site, not a mirror. */
export const isHfMirrorActive = (): boolean => hfBaseUrl !== HF_DOMAIN;

/** True for an https URL on huggingface.co itself (the only host a token may reach). */
export const isOfficialHfUrl = (url: string | null | undefined): boolean => {
  if (!url) {
    return false;
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.host === HF_HOST;
  } catch {
    return false;
  }
};

/** The Authorization token to send with [url]: never off huggingface.co. */
export const hfTokenFor = (
  url: string,
  token: string | null | undefined,
): string | null => (token && isOfficialHfUrl(url) ? token : null);

/**
 * The URL to request for a stored Hugging Face URL: an official
 * `https://huggingface.co/...` URL moves onto the configured base; any other
 * URL is returned as is.
 */
export const hfRequestUrl = (url: string): string => {
  if (!isHfMirrorActive() || !isOfficialHfUrl(url)) {
    return url;
  }
  return hfBaseUrl + url.slice(HF_DOMAIN.length);
};

/** Builds `<configured base>/<path>`. */
export const hfUrl = (path: string): string =>
  `${hfBaseUrl}/${path.replace(/^\/+/, '')}`;

export const urls = {
  // API URLs (search, file listing and specs), built from the configured base
  modelsList: () => hfUrl('api/models'),
  modelTree: (modelId: string) => hfUrl(`api/models/${modelId}/tree/main`),
  modelSpecs: (modelId: string) => hfUrl(`api/models/${modelId}`),

  // Stored identity of a model file, always on the official site; the
  // download request goes through hfRequestUrl.
  modelDownloadFile: (modelId: string, filename: string, revision = 'main') =>
    `${HF_DOMAIN}/${modelId}/resolve/${revision}/${filename}`,
  // Web page link, opened in the browser; stays on the official site.
  modelWebPage: (modelId: string) => `${HF_DOMAIN}/${modelId}`,
};
