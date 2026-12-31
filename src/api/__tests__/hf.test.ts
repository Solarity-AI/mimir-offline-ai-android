import axios from 'axios';
import {
  fetchGGUFSpecs,
  fetchModelFilesDetails,
  fetchModelInfo,
  fetchModels,
} from '../hf';
import {setHfBaseUrl} from '../../config/urls';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('fetchModels', () => {
  it('should fetch models with basic parameters', async () => {
    const mockResponse = {
      data: [{id: 'model1'}],
      headers: {link: '<next-page-link>'},
    };
    mockedAxios.get.mockResolvedValueOnce(mockResponse);

    const result = await fetchModels({search: 'test'});

    expect(mockedAxios.get).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        params: expect.objectContaining({search: 'test'}),
      }),
    );
    expect(result).toEqual({
      models: [{id: 'model1'}],
      nextLink: 'next-page-link',
    });
  });

  it('should handle missing pagination link', async () => {
    const mockResponse = {
      data: [{id: 'model1'}],
      headers: {},
    };
    mockedAxios.get.mockResolvedValueOnce(mockResponse);

    const result = await fetchModels({});
    expect(result.nextLink).toBeNull();
  });

  it('picks rel="next" when other link relations precede it', async () => {
    mockedAxios.get.mockResolvedValueOnce({
      data: [{id: 'model2'}],
      headers: {
        link: '<https://huggingface.co/api/models?cursor=prev>; rel="prev", <https://huggingface.co/api/models?cursor=next,2>; rel="next"',
      },
    });

    const result = await fetchModels({});
    expect(result.nextLink).toBe(
      'https://huggingface.co/api/models?cursor=next,2',
    );
  });

  it('returns null when Link header has only non-next relations', async () => {
    mockedAxios.get.mockResolvedValueOnce({
      data: [{id: 'model3'}],
      headers: {
        link: '<https://huggingface.co/api/models?cursor=prev>; rel="prev"',
      },
    });

    const result = await fetchModels({});
    expect(result.nextLink).toBeNull();
  });

  it('parses capitalized Link header, unquoted rel, and multi-token rel values', async () => {
    mockedAxios.get.mockResolvedValueOnce({
      data: [],
      headers: {
        Link: '<https://huggingface.co/api/models?cursor=c2>; REL=NEXT',
      },
    });
    expect((await fetchModels({})).nextLink).toBe(
      'https://huggingface.co/api/models?cursor=c2',
    );

    mockedAxios.get.mockResolvedValueOnce({
      data: [],
      headers: {
        link: '<https://huggingface.co/api/models?cursor=c3>; title="a; rel=prev"; rel="prefetch next"',
      },
    });
    expect((await fetchModels({})).nextLink).toBe(
      'https://huggingface.co/api/models?cursor=c3',
    );
  });
});

describe('API error handling', () => {
  it('should handle network errors in fetchModels', async () => {
    const error = new Error('Network error');
    mockedAxios.get.mockRejectedValueOnce(error);

    await expect(fetchModels({})).rejects.toThrow('Network error');
  });

  it('should handle non-ok responses in fetchModelFilesDetails', async () => {
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: false,
      statusText: 'Not Found',
    });

    await expect(fetchModelFilesDetails('model1')).rejects.toThrow(
      'Error fetching model files: Not Found',
    );
  });

  it('preserves HTTP 401 and 403 status codes in fetchModelFilesDetails and fetchGGUFSpecs', async () => {
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: false,
      status: 401,
      statusText: 'Unauthorized',
    });
    await expect(fetchModelFilesDetails('org/gated')).rejects.toThrow(
      'Error fetching model files (status: 401): Unauthorized',
    );

    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: false,
      status: 403,
      statusText: 'Forbidden',
    });
    await expect(fetchGGUFSpecs('org/gated')).rejects.toThrow(
      'Error fetching GGUF specs (status: 403): Forbidden',
    );
  });
});

describe('fetchGGUFSpecs', () => {
  it('should parse GGUF specs correctly', async () => {
    const mockSpecs = {
      gguf: {
        params: 7,
        type: 'f16',
      },
    };
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(mockSpecs),
    });

    const result = await fetchGGUFSpecs('model1');
    expect(result).toEqual(mockSpecs);
  });
});

describe('fetchModelInfo', () => {
  it('returns the GGUF details in the structure of the hub', async () => {
    const gguf = {total: 7e9, architecture: 'llama', context_length: 4096};
    mockedAxios.get.mockResolvedValueOnce({
      data: {_id: 'a', id: 'org/repo', config: {}, gguf},
      headers: {},
    });

    expect(await fetchModelInfo({repoId: 'org/repo'})).toEqual({
      _id: 'a',
      id: 'org/repo',
      gguf,
    });
  });
});

describe('Hugging Face base URL and token', () => {
  const MIRROR = 'https://hf-mirror.example';
  const okFetch = () =>
    (global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve([]),
    }));
  const fetchCall = () => (global.fetch as jest.Mock).mock.calls[0];
  const axiosCall = () => mockedAxios.get.mock.calls[0];

  beforeEach(() => {
    mockedAxios.get.mockReset();
    mockedAxios.get.mockResolvedValue({data: [], headers: {}});
  });

  afterEach(() => {
    setHfBaseUrl(null);
  });

  it('sends every request and the token to huggingface.co by default', async () => {
    okFetch();
    await fetchModels({authToken: 'secret'});
    await fetchModelInfo({repoId: 'org/repo', authToken: 'secret'});
    await fetchModelFilesDetails('org/repo', 'secret');

    const [searchUrl, searchConfig] = mockedAxios.get.mock.calls[0];
    const [infoUrl, infoConfig] = mockedAxios.get.mock.calls[1];
    const [treeUrl, treeInit] = fetchCall();
    expect(searchUrl).toBe('https://huggingface.co/api/models');
    expect(infoUrl).toBe('https://huggingface.co/api/models/org/repo');
    expect(treeUrl).toBe(
      'https://huggingface.co/api/models/org/repo/tree/main?recursive=true',
    );
    for (const headers of [
      searchConfig!.headers,
      infoConfig!.headers,
      treeInit.headers,
    ]) {
      expect(headers.Authorization).toBe('Bearer secret');
    }
  });

  it('sends search, file listing and specs to the mirror without the token', async () => {
    setHfBaseUrl(MIRROR);
    okFetch();

    await fetchModels({authToken: 'secret'});
    await fetchModelInfo({
      repoId: 'org/repo',
      revision: 'abc',
      authToken: 'secret',
    });
    await fetchModelFilesDetails('org/repo', 'secret');
    await fetchGGUFSpecs('org/repo', 'secret');

    const [searchUrl, searchConfig] = mockedAxios.get.mock.calls[0];
    const [infoUrl, infoConfig] = mockedAxios.get.mock.calls[1];
    const [treeUrl, treeInit] = (global.fetch as jest.Mock).mock.calls[0];
    const [specsUrl, specsInit] = (global.fetch as jest.Mock).mock.calls[1];
    expect(searchUrl).toBe(`${MIRROR}/api/models`);
    expect(infoUrl).toBe(`${MIRROR}/api/models/org/repo/revision/abc`);
    expect(treeUrl).toBe(
      `${MIRROR}/api/models/org/repo/tree/main?recursive=true`,
    );
    expect(specsUrl).toBe(`${MIRROR}/api/models/org/repo?expand[]=gguf`);
    for (const headers of [
      searchConfig!.headers,
      infoConfig!.headers,
      treeInit.headers,
      specsInit.headers,
    ]) {
      expect(headers.Authorization).toBeUndefined();
    }
  });

  it('keeps paging on the mirror when the next link names huggingface.co', async () => {
    setHfBaseUrl(MIRROR);

    await fetchModels({
      nextPageUrl: 'https://huggingface.co/api/models?cursor=abc',
      authToken: 'secret',
    });

    const [url, config] = axiosCall();
    expect(url).toBe(`${MIRROR}/api/models?cursor=abc`);
    expect(config!.headers!.Authorization).toBeUndefined();
  });

  it('never sends the token to a next link on another host', async () => {
    await fetchModels({
      nextPageUrl: 'https://evil.example/api/models?cursor=abc',
      authToken: 'secret',
    });

    const [url, config] = axiosCall();
    expect(url).toBe('https://evil.example/api/models?cursor=abc');
    expect(config!.headers!.Authorization).toBeUndefined();
  });
});
