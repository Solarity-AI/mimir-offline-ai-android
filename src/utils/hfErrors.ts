import {ErrorState} from './errors';

export const HF_TOKENS_URL = 'https://huggingface.co/settings/tokens';

const HF_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;
const EXPIRED_TOKEN_RE =
  /\b(expired|revoked)\b|invalid\s+(or\s+expired\s+)?token|token\s+(is\s+)?(invalid|expired|revoked)/i;

export type HfAccessErrorKind =
  'missingToken' | 'tokenDisabled' | 'expiredToken' | 'forbidden' | 'other';

export interface HfModelLinkSource {
  hfUrl?: string;
  author?: string;
  repo?: string;
  id?: string;
  hfModel?: {
    id?: string;
  };
}

export interface HfAccessErrorContext {
  hasToken: boolean;
  tokenEnabled: boolean;
  model?: HfModelLinkSource | null;
  modelId?: string;
}

export interface HfAccessErrorGuidance {
  kind: HfAccessErrorKind;
  httpStatus?: 401 | 403;
  modelPageUrl?: string;
  tokenPageUrl?: string;
  primaryLinkUrl?: string;
  primaryLinkKind?: 'modelPage' | 'tokenPage';
}

function isValidRepoSegment(segment: string): boolean {
  return (
    segment.length > 0 &&
    segment !== '.' &&
    segment !== '..' &&
    HF_SEGMENT_RE.test(segment)
  );
}

function normalizeRepoId(
  raw: string | undefined,
  allowFileSuffix = false,
): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return undefined;
  }
  const parts = trimmed.split('/');
  if (parts.length === 2 || (allowFileSuffix && parts.length >= 3)) {
    const [owner, repo] = parts;
    if (isValidRepoSegment(owner) && isValidRepoSegment(repo)) {
      return `${owner}/${repo}`;
    }
  }
  return undefined;
}

/**
 * Resolves the canonical Hugging Face model page URL for a model or repo id.
 */
export function hfModelPageUrl(
  model?: HfModelLinkSource | null,
  modelId?: string,
): string | undefined {
  const direct = model?.hfUrl?.trim();
  if (direct && /^https:\/\//i.test(direct)) {
    return direct;
  }
  const repo = model?.repo?.trim();
  const author = model?.author?.trim();
  const candidates = [
    normalizeRepoId(repo),
    author && repo && !repo.includes('/')
      ? normalizeRepoId(`${author}/${repo}`)
      : undefined,
    normalizeRepoId(model?.hfModel?.id),
    normalizeRepoId(modelId, true),
    normalizeRepoId(model?.id, true),
  ];
  const resolved = candidates.find(Boolean);
  return resolved ? `https://huggingface.co/${resolved}` : undefined;
}

export function isExpiredTokenError(
  error: ErrorState | null | undefined,
): boolean {
  if (!error) {
    return false;
  }
  if (error.metadata?.tokenExpired === true) {
    return true;
  }
  return EXPIRED_TOKEN_RE.test(error.message ?? '');
}

/**
 * Maps a Hugging Face error state and current token configuration to the
 * actionable failure category and direct page links (token settings or model
 * access page).
 */
export function classifyHfAccessError(
  error: ErrorState | null | undefined,
  context: HfAccessErrorContext,
): HfAccessErrorGuidance {
  const modelPageUrl = hfModelPageUrl(
    context.model,
    context.modelId ?? error?.metadata?.modelId,
  );

  if (!error) {
    return {kind: 'other', modelPageUrl};
  }

  if (error.code === 'authentication') {
    if (context.hasToken && !context.tokenEnabled) {
      return {
        kind: 'tokenDisabled',
        httpStatus: 401,
        modelPageUrl,
        tokenPageUrl: HF_TOKENS_URL,
        primaryLinkUrl: HF_TOKENS_URL,
        primaryLinkKind: 'tokenPage',
      };
    }

    if (
      (context.hasToken && context.tokenEnabled) ||
      isExpiredTokenError(error)
    ) {
      return {
        kind: 'expiredToken',
        httpStatus: 401,
        modelPageUrl,
        tokenPageUrl: HF_TOKENS_URL,
        primaryLinkUrl: HF_TOKENS_URL,
        primaryLinkKind: 'tokenPage',
      };
    }

    return {
      kind: 'missingToken',
      httpStatus: 401,
      modelPageUrl,
      tokenPageUrl: HF_TOKENS_URL,
      primaryLinkUrl: HF_TOKENS_URL,
      primaryLinkKind: 'tokenPage',
    };
  }

  if (error.code === 'authorization') {
    return {
      kind: 'forbidden',
      httpStatus: 403,
      modelPageUrl,
      tokenPageUrl: HF_TOKENS_URL,
      primaryLinkUrl: modelPageUrl ?? HF_TOKENS_URL,
      primaryLinkKind: modelPageUrl ? 'modelPage' : 'tokenPage',
    };
  }

  if (error.code === 'storage' || error.code === 'systemStop') {
    return {kind: 'other'};
  }

  return {
    kind: 'other',
    modelPageUrl,
    primaryLinkUrl: modelPageUrl,
    primaryLinkKind: modelPageUrl ? 'modelPage' : undefined,
  };
}
