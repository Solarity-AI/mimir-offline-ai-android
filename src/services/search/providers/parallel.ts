import type {SearchProvider, SearchHit, SearchOptions} from '../types';
import {asString, asStringArray, fetchJson, isRecord, requireKey} from './http';

/**
 * Ships gated (SearchProviderStore `selectable: false`) — listed but not
 * selectable until free-tier/PAYG terms are confirmed.
 */
export class ParallelProvider implements SearchProvider {
  readonly id = 'parallel' as const;

  constructor(private getKey: () => string) {}

  async search(
    query: string,
    opts: SearchOptions,
    signal?: AbortSignal,
  ): Promise<SearchHit[]> {
    const key = requireKey(this.getKey(), 'Parallel');
    const data = await fetchJson<unknown>(
      'https://api.parallel.ai/v1/search',
      {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'x-api-key': key},
        body: JSON.stringify({
          objective: query,
          max_results: opts.maxResults,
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
        snippet: asStringArray(r.excerpts).join(' '),
        ...(publishedDate ? {publishedAt: publishedDate} : {}),
      };
    });
  }
}
