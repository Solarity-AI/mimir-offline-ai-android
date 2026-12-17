import type {SearchProvider, SearchHit, SearchOptions} from '../types';
import {asString, fetchJson, isRecord, requireKey} from './http';

export class TavilyProvider implements SearchProvider {
  readonly id = 'tavily' as const;

  constructor(private getKey: () => string) {}

  async search(
    query: string,
    opts: SearchOptions,
    signal?: AbortSignal,
  ): Promise<SearchHit[]> {
    const key = requireKey(this.getKey(), 'Tavily');
    const data = await fetchJson<unknown>(
      'https://api.tavily.com/search',
      {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          api_key: key,
          query,
          max_results: opts.maxResults,
          search_depth: 'basic',
        }),
        signal,
      },
      {retryOn429: true},
    );
    const results = isRecord(data) ? data.results : undefined;
    if (!Array.isArray(results)) {
      throw new Error('unexpected response');
    }
    return results.filter(isRecord).map(r => {
      const publishedDate = asString(r.published_date);
      return {
        title: asString(r.title),
        url: asString(r.url),
        snippet: asString(r.content),
        ...(publishedDate ? {publishedAt: publishedDate} : {}),
      };
    });
  }
}
