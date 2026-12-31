import axios from 'axios';

import {hfRequestUrl, hfTokenFor, urls} from '../config';

import {retryAfterMs, waitOrCancel} from '../services/search/providers/http';
import {hfUserAgent} from '../utils/hfUserAgent';
import {
  GGUFSpecs,
  HuggingFaceModel,
  HuggingFaceModelsResponse,
  ModelFileDetails,
} from '../utils/types';

// The HF token is sent only to huggingface.co itself, never to a mirror.
const hfHeaders = (
  url: string,
  authToken?: string | null,
): Record<string, string> => {
  const headers: Record<string, string> = {'User-Agent': hfUserAgent()};
  const token = hfTokenFor(url, authToken);
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
};

/**
 * Extracts the `rel="next"` target URL from an RFC 8288 `Link` header.
 * Preserves a bare `<url>` without any `rel` parameter for legacy responses.
 */
const parseNextLink = (
  headers: Record<string, unknown> | undefined,
): string | null => {
  const raw = headers?.link ?? headers?.Link;
  const linkHeader = Array.isArray(raw)
    ? raw.filter((v): v is string => typeof v === 'string').join(', ')
    : typeof raw === 'string'
      ? raw
      : '';
  if (!linkHeader) {
    return null;
  }

  const entryPattern =
    /<([^>]*)>((?:\s*;\s*[^,;=]+(?:\s*=\s*(?:"[^"]*"|[^,;]*))?)*)/g;
  const paramPattern =
    /;\s*([^,;=]+?)(?:\s*=\s*(?:"([^"]*)"|([^,;]*)))?(?=\s*(?:;|$))/g;
  let firstBareUrl: string | null = null;
  let sawAnyRel = false;
  let match: RegExpExecArray | null;

  while ((match = entryPattern.exec(linkHeader)) !== null) {
    const url = match[1].trim();
    const params = match[2];
    if (!url) {
      continue;
    }

    let entryHasRel = false;
    let paramMatch: RegExpExecArray | null;
    paramPattern.lastIndex = 0;
    while ((paramMatch = paramPattern.exec(params)) !== null) {
      if (paramMatch[1].trim().toLowerCase() !== 'rel') {
        continue;
      }
      entryHasRel = true;
      sawAnyRel = true;
      const relValue = (paramMatch[2] ?? paramMatch[3] ?? '')
        .trim()
        .toLowerCase();
      if (relValue.split(/\s+/).includes('next')) {
        return url;
      }
    }

    if (!entryHasRel && firstBareUrl === null) {
      firstBareUrl = url;
    }
  }

  return sawAnyRel ? null : firstBareUrl;
};

// Back-off before each retry of a rate-limited search.
const RATE_LIMIT_WAITS_MS = [1000, 3000];

// A longer wait than this is the user's to decide, not a spinner's.
const MAX_RATE_LIMIT_WAIT_MS = 5000;

/**
 * The wait the hub asks for: `Retry-After`, or the seconds until the window
 * resets in `RateLimit: "api";r=0;t=42`. Null when it names none.
 */
const requestedWaitMs = (headers: unknown): number | null => {
  const values = new Map(
    Object.entries((headers ?? {}) as Record<string, unknown>).map(
      ([name, value]) => [name.toLowerCase(), String(value)],
    ),
  );
  const retryAfter = values.get('retry-after');
  const reset = values.get('ratelimit')?.match(/;\s*t=(\d+)/)?.[1];
  const wait =
    (retryAfter !== undefined ? retryAfterMs(retryAfter) : null) ??
    (reset !== undefined ? Number(reset) * 1000 : null);
  return wait !== null && wait >= 0 ? wait : null;
};

/** Runs a hub request again after a 429, unless the wait would be long. */
const withRateLimitRetry = async <T>(
  request: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request();
    } catch (error) {
      if (
        attempt >= RATE_LIMIT_WAITS_MS.length ||
        !axios.isAxiosError(error) ||
        error.response?.status !== 429
      ) {
        throw error;
      }
      const wait = Math.max(
        RATE_LIMIT_WAITS_MS[attempt],
        requestedWaitMs(error.response.headers) ?? 0,
      );
      if (wait > MAX_RATE_LIMIT_WAIT_MS) {
        throw error;
      }
      await waitOrCancel(wait, signal);
    }
  }
};

/**
 * Get information from all models in the Hub.
 * The response is paginated, use the Link header to get the next pages.
 *
 * search: Filter based on substrings for repos and their usernames, such as resnet or microsoft
 * author: Filter models by an author or organization, such as huggingface or microsoft
 * filter: Filter based on tags, such as text-classification or spacy.
 * sort: Property to use when sorting, such as downloads or author.
 * direction: Direction in which to sort, such as -1 for descending, and anything else for ascending.
 * limit: Limit the number of models fetched.
 * full: Whether to fetch most model data, such as all tags, the files, etc.
 * config: Whether to also fetch the repo config.
 * signal: Stops the request and any retry after a rate limit.
 *
 * @see https://huggingface.co/docs/api-reference/api-endpoints#get-models
 */
export async function fetchModels({
  search,
  author,
  filter,
  sort,
  direction,
  limit,
  full,
  config,
  nextPageUrl,
  authToken,
  signal,
}: {
  search?: string;
  author?: string;
  filter?: string;
  sort?: string;
  direction?: string;
  limit?: number;
  full?: boolean;
  config?: boolean;
  nextPageUrl?: string;
  authToken?: string | null;
  signal?: AbortSignal;
}): Promise<HuggingFaceModelsResponse> {
  try {
    // A Link header from the server may name the official site; keep paging
    // on the configured base.
    const url = nextPageUrl ? hfRequestUrl(nextPageUrl) : urls.modelsList();
    const headers = hfHeaders(url, authToken);

    const response = await withRateLimitRetry(
      () =>
        axios.get(url, {
          params: {
            search,
            author,
            filter,
            sort,
            direction,
            limit,
            full,
            config,
          },
          headers,
          signal,
        }),
      signal,
    );

    const nextLink = parseNextLink(
      response.headers as Record<string, unknown> | undefined,
    );

    return {
      models: response.data as HuggingFaceModel[],
      nextLink,
    };
  } catch (error) {
    if (!signal?.aborted) {
      console.error('Error fetching models:', error);
    }
    throw error;
  }
}

/**
 * Fetches the details of the model's files. Mainly the size is used.
 * @param modelId - The ID of the model.
 * @param authToken - Optional authentication token for accessing private models
 * @returns An array of ModelFileDetails.
 */
export const fetchModelFilesDetails = async (
  modelId: string,
  authToken?: string | null,
): Promise<ModelFileDetails[]> => {
  const url = `${urls.modelTree(modelId)}?recursive=true`;

  try {
    const headers = hfHeaders(url, authToken);

    const response = await fetch(url, {headers});

    if (!response.ok) {
      const statusPart =
        typeof response.status === 'number'
          ? ` (status: ${response.status})`
          : '';
      throw new Error(
        `Error fetching model files${statusPart}: ${response.statusText}`,
      );
    }

    const data: ModelFileDetails[] = await response.json();
    return data;
  } catch (error) {
    console.error('Failed to fetch model files:', error);
    throw error;
  }
};

/**
 * Fetches the specs of the GGUF for a specific model.
 * @param modelId - The ID of the model.
 * @param authToken - Optional authentication token for accessing private models
 * @returns The GGUF specs.
 */
export const fetchGGUFSpecs = async (
  modelId: string,
  authToken?: string | null,
): Promise<GGUFSpecs> => {
  const url = `${urls.modelSpecs(modelId)}?expand[]=gguf`;

  try {
    const headers = hfHeaders(url, authToken);

    const response = await fetch(url, {headers});

    if (!response.ok) {
      const statusPart =
        typeof response.status === 'number'
          ? ` (status: ${response.status})`
          : '';
      throw new Error(
        `Error fetching GGUF specs${statusPart}: ${response.statusText}`,
      );
    }

    const data: GGUFSpecs = await response.json();
    return data;
  } catch (error) {
    console.error('Failed to fetch GGUF specs:', error);
    throw error;
  }
};

/**
 * Fetches complete model information from HuggingFace API
 * @param repoId - The repository ID (e.g., "microsoft/DialoGPT-medium")
 * @param revision - Optional revision/branch (defaults to main)
 * @param full - Whether to fetch full model data
 * @param authToken - Optional authentication token for accessing private models
 * @param stripFields - Optional array of fields to remove from the result
 * @returns Partial HuggingFaceModel, with `gguf` as the hub reports it
 */
export async function fetchModelInfo({
  repoId,
  revision,
  full,
  authToken,
  stripFields = ['spaces', 'cardData', 'config'], // Default fields to strip
}: {
  repoId: string;
  revision?: string;
  full?: boolean;
  authToken?: string | null;
  stripFields?: string[];
}): Promise<Partial<HuggingFaceModel>> {
  const base = revision
    ? `${urls.modelSpecs(repoId)}/revision/${revision}`
    : urls.modelSpecs(repoId);
  const headers = hfHeaders(base, authToken);

  try {
    const response = await axios.get<any>(base, {
      params: {
        full,
      },
      headers,
    });

    const modelData: Partial<HuggingFaceModel> = {...response.data};

    // Remove unwanted fields
    for (const field of stripFields) {
      delete (modelData as any)[field];
    }

    return modelData;
  } catch (error) {
    console.error('Failed to fetch model info:', error);
    throw error;
  }
}
