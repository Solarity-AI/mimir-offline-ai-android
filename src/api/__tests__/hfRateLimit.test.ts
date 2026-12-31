import axios from 'axios';

import {fetchModels} from '../hf';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

const limited = (headers: Record<string, string> = {}) => ({
  isAxiosError: true,
  response: {status: 429, headers},
});
const page = {data: [{id: 'model1'}], headers: {}};

const outcome = (request: Promise<unknown>) =>
  request.then(
    () => 'loaded',
    error => error?.response?.status ?? error?.message,
  );

describe('fetchModels on a rate limit', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockedAxios.get.mockReset();
    mockedAxios.isAxiosError.mockImplementation(
      error => (error as {isAxiosError?: boolean})?.isAxiosError === true,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('searches again after a growing wait', async () => {
    mockedAxios.get
      .mockRejectedValueOnce(limited())
      .mockRejectedValueOnce(limited())
      .mockResolvedValueOnce(page);
    const result = outcome(fetchModels({search: 'gemma'}));

    await jest.advanceTimersByTimeAsync(999);
    expect(mockedAxios.get).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(mockedAxios.get).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(2999);
    expect(mockedAxios.get).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1);

    expect(await result).toBe('loaded');
    expect(mockedAxios.get).toHaveBeenCalledTimes(3);
  });

  it('gives the 429 to the caller after 2 retries', async () => {
    mockedAxios.get.mockRejectedValue(limited());
    const result = outcome(fetchModels({}));

    await jest.advanceTimersByTimeAsync(60000);

    expect(await result).toBe(429);
    expect(mockedAxios.get).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['Retry-After', {'Retry-After': '4'}],
    ['RateLimit', {ratelimit: '"api";r=0;t=4'}],
  ])('waits as long as %s asks', async (_name, headers) => {
    mockedAxios.get
      .mockRejectedValueOnce(limited(headers as Record<string, string>))
      .mockResolvedValueOnce(page);
    const result = outcome(fetchModels({}));

    await jest.advanceTimersByTimeAsync(3999);
    expect(mockedAxios.get).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);

    expect(await result).toBe('loaded');
  });

  it('does not retry when the hub asks for a long wait', async () => {
    mockedAxios.get.mockRejectedValue(limited({ratelimit: '"api";r=0;t=240'}));

    expect(await outcome(fetchModels({}))).toBe(429);
    expect(mockedAxios.get).toHaveBeenCalledTimes(1);
  });

  it('does not retry another failure', async () => {
    mockedAxios.get.mockRejectedValue({
      isAxiosError: true,
      response: {status: 500, headers: {}},
    });

    expect(await outcome(fetchModels({}))).toBe(500);
    expect(mockedAxios.get).toHaveBeenCalledTimes(1);
  });

  it('sends no retry once the search is cancelled', async () => {
    mockedAxios.get.mockRejectedValue(limited());
    const controller = new AbortController();
    const result = outcome(fetchModels({signal: controller.signal}));
    await jest.advanceTimersByTimeAsync(500);

    controller.abort();
    await jest.advanceTimersByTimeAsync(60000);

    expect(await result).toBe('cancelled');
    expect(mockedAxios.get).toHaveBeenCalledTimes(1);
  });
});
