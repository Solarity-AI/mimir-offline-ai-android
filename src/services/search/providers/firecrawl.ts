import type {
  SearchProvider,
  SearchHit,
  SearchOptions,
  PageContent,
} from '../types';
import {asString, fetchJson, isRecord, requireKey} from './http';

const SCRAPE_SERVER_TIMEOUT_MS = 10000;

export class FirecrawlProvider implements SearchProvider {
  readonly id = 'firecrawl' as const;

  constructor(private getKey: () => string) {}

  async search(
    query: string,
    opts: SearchOptions,
    signal?: AbortSignal,
  ): Promise<SearchHit[]> {
    const res = await this.post<unknown>(
      '/search',
      {query, limit: opts.maxResults},
      {retryOn429: true, signal},
    );
    if (!isRecord(res) || res.success !== true || !isRecord(res.data)) {
      throw new Error('unexpected response');
    }
    const web = res.data.web;
    if (web !== undefined && web !== null && !Array.isArray(web)) {
      throw new Error('unexpected response');
    }
    return (web ?? []).filter(isRecord).map(r => ({
      title: asString(r.title),
      url: asString(r.url),
      snippet: asString(r.description),
    }));
  }

  async read(url: string, signal?: AbortSignal): Promise<PageContent> {
    const res = await this.post<unknown>(
      '/scrape',
      {
        url,
        formats: ['markdown'],
        onlyMainContent: true,
        timeout: SCRAPE_SERVER_TIMEOUT_MS,
      },
      {signal},
    );
    if (!isRecord(res) || res.success !== true || !isRecord(res.data)) {
      throw new Error('scrape failed');
    }
    const metadata: Record<string, unknown> = isRecord(res.data.metadata)
      ? res.data.metadata
      : {};
    const code = metadata.statusCode;
    if (typeof code === 'number' && code >= 400) {
      throw new Error(`page returned ${code}`);
    }
    const title = asString(metadata.title);
    return {
      url,
      ...(title ? {title} : {}),
      text: asString(res.data.markdown),
    };
  }

  private post<T>(
    path: string,
    body: Record<string, unknown>,
    {retryOn429, signal}: {retryOn429?: boolean; signal?: AbortSignal} = {},
  ): Promise<T> {
    const key = requireKey(this.getKey(), 'Firecrawl');
    return fetchJson<T>(
      `https://api.firecrawl.dev/v2${path}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({...body, origin: 'pocketpal'}),
        signal,
      },
      {retryOn429},
    );
  }
}
