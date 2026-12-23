import {
  HF_DOMAIN,
  getHfBaseUrl,
  hfRequestUrl,
  hfTokenFor,
  hfUrl,
  isHfMirrorActive,
  isOfficialHfUrl,
  normalizeHfBaseUrl,
  setHfBaseUrl,
  urls,
} from '../urls';

const MIRROR = 'https://hf-mirror.example';
const PREFIXED_MIRROR = 'https://mirror.example/hf';

afterEach(() => {
  setHfBaseUrl(null);
});

describe('normalizeHfBaseUrl', () => {
  it.each([
    ['', HF_DOMAIN],
    ['   ', HF_DOMAIN],
    [undefined, HF_DOMAIN],
    ['https://huggingface.co', HF_DOMAIN],
    ['https://huggingface.co/', HF_DOMAIN],
    ['  https://HF-Mirror.Example//  ', MIRROR],
    ['https://mirror.example/hf/', PREFIXED_MIRROR],
    ['https://mirror.example:8443', 'https://mirror.example:8443'],
  ])('accepts %p as %p', (input, expected) => {
    expect(normalizeHfBaseUrl(input)).toEqual({ok: true, value: expected});
  });

  it.each([
    ['http://hf-mirror.example', 'notHttps'],
    ['HTTP://hf-mirror.example', 'notHttps'],
    ['ftp://hf-mirror.example', 'notHttps'],
    ['https://user:secret@hf-mirror.example', 'credentials'],
    ['https://token@hf-mirror.example', 'credentials'],
    ['https://user@hf-mirror.example/path', 'credentials'],
    ['hf-mirror.example', 'invalid'],
    ['https://', 'invalid'],
    ['https://hf-mirror.example/?a=1', 'invalid'],
    ['https://hf-mirror.example/#x', 'invalid'],
  ])('refuses %p (%s)', (input, error) => {
    expect(normalizeHfBaseUrl(input)).toEqual({ok: false, error});
  });
});

describe('setHfBaseUrl', () => {
  it('defaults to huggingface.co', () => {
    expect(getHfBaseUrl()).toBe(HF_DOMAIN);
    expect(isHfMirrorActive()).toBe(false);
  });

  it('applies a valid mirror', () => {
    expect(setHfBaseUrl(`${MIRROR}/`)).toBe(MIRROR);
    expect(getHfBaseUrl()).toBe(MIRROR);
    expect(isHfMirrorActive()).toBe(true);
  });

  it('falls back to huggingface.co for an invalid value', () => {
    setHfBaseUrl(MIRROR);
    expect(setHfBaseUrl('http://hf-mirror.example')).toBe(HF_DOMAIN);
    expect(isHfMirrorActive()).toBe(false);
  });
});

// Every Hugging Face URL the app requests, built under each base.
const REPO = 'org/model-GGUF';
const FILE_URL = `${HF_DOMAIN}/${REPO}/resolve/main/model-Q4_K_M.gguf`;
const builtUrls = () => ({
  search: urls.modelsList(),
  fileList: urls.modelTree(REPO),
  specs: urls.modelSpecs(REPO),
  download: hfRequestUrl(urls.modelDownloadFile(REPO, 'model-Q4_K_M.gguf')),
  storedFile: hfRequestUrl(FILE_URL),
  ttsFile: hfRequestUrl(
    `${HF_DOMAIN}/datasets/palshub/phonemizer-dicts/resolve/main/en-us.bin`,
  ),
  helper: hfUrl('/api/models'),
});

describe.each([
  [HF_DOMAIN, HF_DOMAIN],
  [MIRROR, MIRROR],
  [`${PREFIXED_MIRROR}/`, PREFIXED_MIRROR],
])('with base %p', (input, base) => {
  beforeEach(() => {
    setHfBaseUrl(input);
  });

  it('builds every Hugging Face URL from the configured base', () => {
    expect(builtUrls()).toEqual({
      search: `${base}/api/models`,
      fileList: `${base}/api/models/${REPO}/tree/main`,
      specs: `${base}/api/models/${REPO}`,
      download: `${base}/${REPO}/resolve/main/model-Q4_K_M.gguf`,
      storedFile: `${base}/${REPO}/resolve/main/model-Q4_K_M.gguf`,
      ttsFile: `${base}/datasets/palshub/phonemizer-dicts/resolve/main/en-us.bin`,
      helper: `${base}/api/models`,
    });
  });

  it('keeps stored identity and web pages on huggingface.co', () => {
    expect(urls.modelDownloadFile(REPO, 'a.gguf')).toBe(
      `${HF_DOMAIN}/${REPO}/resolve/main/a.gguf`,
    );
    expect(urls.modelWebPage(REPO)).toBe(`${HF_DOMAIN}/${REPO}`);
  });

  it('requests a pinned revision of a file from the configured base', () => {
    const revision = '0123456789abcdef0123456789abcdef01234567';
    const stored = urls.modelDownloadFile(REPO, 'a.gguf', revision);
    expect(stored).toBe(`${HF_DOMAIN}/${REPO}/resolve/${revision}/a.gguf`);
    expect(hfRequestUrl(stored)).toBe(
      `${base}/${REPO}/resolve/${revision}/a.gguf`,
    );
  });

  it('leaves non-Hugging Face URLs alone', () => {
    const others = [
      'https://example.com/model.gguf',
      'http://huggingface.co/org/repo/resolve/main/a.gguf',
      'https://huggingface.co.evil.example/org/repo',
      'https://cdn-lfs.huggingface.co/x',
    ];
    expect(others.map(hfRequestUrl)).toEqual(others);
  });

  it('sends the token only to huggingface.co itself', () => {
    const search = urls.modelsList();
    expect(hfTokenFor(search, 'secret')).toBe(
      base === HF_DOMAIN ? 'secret' : null,
    );
    expect(hfTokenFor(hfRequestUrl(FILE_URL), 'secret')).toBe(
      base === HF_DOMAIN ? 'secret' : null,
    );
  });
});

describe('isOfficialHfUrl and hfTokenFor', () => {
  it.each([
    [`${HF_DOMAIN}/api/models`, true],
    ['http://huggingface.co/api/models', false],
    ['https://huggingface.co.evil.example/api', false],
    ['https://evil.example/huggingface.co/api', false],
    [`${MIRROR}/api/models`, false],
    ['not a url', false],
    ['', false],
  ])('%p is official: %p', (url, official) => {
    expect(isOfficialHfUrl(url)).toBe(official);
    expect(hfTokenFor(url, 'secret')).toBe(official ? 'secret' : null);
  });

  it('returns no token when none is set', () => {
    expect(hfTokenFor(`${HF_DOMAIN}/api/models`, null)).toBeNull();
    expect(hfTokenFor(`${HF_DOMAIN}/api/models`, '')).toBeNull();
  });
});
