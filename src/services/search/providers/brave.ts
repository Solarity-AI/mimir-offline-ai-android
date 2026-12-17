import type {SearchProvider, SearchHit, SearchOptions} from '../types';
import {asString, fetchJson, isRecord, requireKey} from './http';

export class BraveProvider implements SearchProvider {
  readonly id = 'brave' as const;

  constructor(private getKey: () => string) {}

  async search(
    query: string,
    opts: SearchOptions,
    signal?: AbortSignal,
  ): Promise<SearchHit[]> {
    const key = requireKey(this.getKey(), 'Brave');
    const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(
      query,
    )}&count=${opts.maxResults}`;
    const data = await fetchJson<unknown>(
      url,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-Subscription-Token': key,
        },
        signal,
      },
      {retryOn429: true},
    );
    if (!isRecord(data) || data.type !== 'search') {
      throw new Error('unexpected response');
    }
    const web = data.web;
    if (web !== undefined && web !== null && !isRecord(web)) {
      throw new Error('unexpected response');
    }
    const rawResults = isRecord(web) ? web.results : undefined;
    if (rawResults !== undefined && !Array.isArray(rawResults)) {
      throw new Error('unexpected response');
    }
    return (rawResults ?? []).filter(isRecord).map(r => {
      const pageAge = asString(r.page_age);
      return {
        title: asString(r.title),
        url: asString(r.url),
        snippet: asString(r.description),
        ...(pageAge ? {publishedAt: pageAge} : {}),
      };
    });
  }
}
