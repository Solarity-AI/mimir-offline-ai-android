import type {
  SearchProvider,
  SearchHit,
  SearchOptions,
  PageContent,
} from '../types';
import {asString, asStringArray, fetchJson, isRecord, requireKey} from './http';

/** Pick Exa's smallest faithful body field: highlights → summary → text. */
const exaSnippet = (r: Record<string, unknown>): string => {
  const highlights = asStringArray(r.highlights);
  if (highlights.length > 0) {
    return highlights.join(' ');
  }
  return typeof r.summary === 'string' ? r.summary : asString(r.text);
};

export class ExaProvider implements SearchProvider {
  readonly id = 'exa' as const;

  constructor(private getKey: () => string) {}

  async search(
    query: string,
    opts: SearchOptions,
    signal?: AbortSignal,
  ): Promise<SearchHit[]> {
    const key = requireKey(this.getKey(), 'Exa');
    const data = await fetchJson<unknown>(
      'https://api.exa.ai/search',
      {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'x-api-key': key},
        body: JSON.stringify({
          query,
          numResults: opts.maxResults,
          contents: {highlights: true, summary: true},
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
      const publishedDate = asString(r.publishedDate);
      return {
        title: asString(r.title),
        url: asString(r.url),
        snippet: exaSnippet(r),
        ...(publishedDate ? {publishedAt: publishedDate} : {}),
      };
    });
  }

  async read(url: string, signal?: AbortSignal): Promise<PageContent> {
    const key = requireKey(this.getKey(), 'Exa');
    const data = await fetchJson<unknown>('https://api.exa.ai/contents', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'x-api-key': key},
      body: JSON.stringify({urls: [url], text: true}),
      signal,
    });
    const results = isRecord(data) ? data.results : undefined;
    if (!Array.isArray(results)) {
      throw new Error('unexpected response');
    }
    const first = isRecord(results[0]) ? results[0] : undefined;
    const title = asString(first?.title);
    return {
      url,
      ...(title ? {title} : {}),
      text: asString(first?.text),
    };
  }
}
