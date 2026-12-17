import type {SearchProvider, SearchProviderId, PageContent} from './types';
import {fetchText} from './providers/http';
import {TavilyProvider} from './providers/tavily';
import {BraveProvider} from './providers/brave';
import {ExaProvider} from './providers/exa';
import {FirecrawlProvider} from './providers/firecrawl';
import {ParallelProvider} from './providers/parallel';
import {YouProvider} from './providers/you';

export type {
  SearchProvider,
  SearchProviderId,
  SearchHit,
  PageContent,
  SearchBudget,
  SearchOptions,
} from './types';
export {
  budgetHits,
  budgetPage,
  getCachedHits,
  setCachedHits,
  resetSearchCache,
} from './searchBudget';

/** Wires each adapter to a key accessor so it reads its BYOK key lazily, without importing the store. */
export const createSearchProvider = (
  id: SearchProviderId,
  getKey: () => string,
): SearchProvider => {
  switch (id) {
    case 'tavily':
      return new TavilyProvider(getKey);
    case 'brave':
      return new BraveProvider(getKey);
    case 'exa':
      return new ExaProvider(getKey);
    case 'firecrawl':
      return new FirecrawlProvider(getKey);
    case 'parallel':
      return new ParallelProvider(getKey);
    case 'you':
      return new YouProvider(getKey);
  }
};

/** Encode raw spaces/non-ASCII without double-encoding existing %XX escapes. */
const encodeReaderTarget = (url: string): string =>
  url
    .split(/(%[0-9A-Fa-f]{2})/g)
    .map((part, idx) => (idx % 2 === 1 ? part : encodeURI(part)))
    .join('');

/** Fallback reader for providers without native read(): r.jina.ai returns clean plain text, no key. */
export const readWithDefaultReader = async (
  url: string,
  signal?: AbortSignal,
): Promise<PageContent> => {
  const text = await fetchText(`https://r.jina.ai/${encodeReaderTarget(url)}`, {
    method: 'GET',
    signal,
  });
  return {url, text};
};
