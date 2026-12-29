import axios from 'axios';

import {createErrorState} from '../errors';
import {
  classifyHfAccessError,
  HF_TOKENS_URL,
  hfModelPageUrl,
  isExpiredTokenError,
} from '../hfErrors';

jest.mock('../../store/UIStore', () => ({
  uiStore: {
    l10n: {
      errors: {
        unexpectedError: 'An unexpected error occurred',
        hfAuthenticationError:
          'Hugging Face authentication error: Token is missing or invalid',
        hfAuthenticationErrorSearch:
          'Hugging Face authentication error: Invalid token',
        hfExpiredTokenError:
          'Hugging Face token expired or invalid. Create a new Read token at huggingface.co/settings/tokens and update it in Settings.',
        authenticationError: 'Authentication error',
        hfAuthorizationError:
          'Hugging Face authorization error: No permission to access this resource',
        authorizationError: 'Authorization error',
        hfServerError: 'HF server error',
        serverError: 'Server error',
        hfNetworkTimeout: 'HF network timeout',
        networkTimeout: 'Network timeout',
        hfNetworkError: 'HF network error',
        networkError: 'Network error',
      },
    },
  },
}));

describe('hfErrors', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('maps 401 without a saved token to missingToken with token and model links', () => {
    const error = createErrorState(
      new Error('Client error: 401'),
      'download',
      'huggingface',
      {modelId: 'meta-llama/Llama-3.2-3B-Instruct'},
    );

    const guidance = classifyHfAccessError(error, {
      hasToken: false,
      tokenEnabled: true,
    });

    expect(guidance.kind).toBe('missingToken');
    expect(guidance.httpStatus).toBe(401);
    expect(guidance.tokenPageUrl).toBe(HF_TOKENS_URL);
    expect(guidance.modelPageUrl).toBe(
      'https://huggingface.co/meta-llama/Llama-3.2-3B-Instruct',
    );
    expect(guidance.primaryLinkUrl).toBe(HF_TOKENS_URL);
    expect(guidance.primaryLinkKind).toBe('tokenPage');
  });

  it('maps 401 with a disabled saved token to tokenDisabled', () => {
    const error = createErrorState(
      new Error('Client error: 401'),
      'download',
      'huggingface',
      {modelId: 'meta-llama/Llama-3.2-3B-Instruct'},
    );

    const guidance = classifyHfAccessError(error, {
      hasToken: true,
      tokenEnabled: false,
    });

    expect(guidance.kind).toBe('tokenDisabled');
    expect(guidance.httpStatus).toBe(401);
    expect(guidance.tokenPageUrl).toBe(HF_TOKENS_URL);
  });

  it('maps 401 with an active saved token or expired-token server response to expiredToken', () => {
    const axiosError = {
      isAxiosError: true,
      response: {
        status: 401,
        data: {error: 'Invalid or expired access token'},
      },
      config: {url: 'https://huggingface.co/api/models'},
    };
    jest.spyOn(axios, 'isAxiosError').mockReturnValue(true);

    const error = createErrorState(axiosError, 'download', 'huggingface');
    expect(error.code).toBe('authentication');
    expect(error.metadata?.tokenExpired).toBe(true);
    expect(error.message).toContain('huggingface.co/settings/tokens');
    expect(isExpiredTokenError(error)).toBe(true);

    const guidance = classifyHfAccessError(error, {
      hasToken: true,
      tokenEnabled: true,
      model: {hfUrl: 'https://huggingface.co/google/gemma-3-4b-it'},
    });
    expect(guidance.kind).toBe('expiredToken');
    expect(guidance.httpStatus).toBe(401);
    expect(guidance.primaryLinkUrl).toBe(HF_TOKENS_URL);
    expect(guidance.primaryLinkKind).toBe('tokenPage');
    expect(guidance.modelPageUrl).toBe(
      'https://huggingface.co/google/gemma-3-4b-it',
    );
  });

  it('detects revoked or expired token error messages without an HTTP status prefix', () => {
    const error = createErrorState(
      new Error('Your Hugging Face token has expired'),
      'download',
      'huggingface',
    );

    expect(error.code).toBe('authentication');
    expect(error.metadata?.tokenExpired).toBe(true);
    expect(
      classifyHfAccessError(error, {hasToken: false, tokenEnabled: false}).kind,
    ).toBe('expiredToken');
  });

  it('maps 403 to forbidden with the model page as primary link', () => {
    const error = createErrorState(
      new Error('Error fetching model files (status: 403): Forbidden'),
      'modelDetails',
      'huggingface',
      {modelId: 'google/gemma-3-4b-it'},
    );

    expect(error.code).toBe('authorization');

    const guidance = classifyHfAccessError(error, {
      hasToken: true,
      tokenEnabled: true,
      model: {hfUrl: 'https://huggingface.co/google/gemma-3-4b-it'},
    });

    expect(guidance.kind).toBe('forbidden');
    expect(guidance.httpStatus).toBe(403);
    expect(guidance.primaryLinkUrl).toBe(
      'https://huggingface.co/google/gemma-3-4b-it',
    );
    expect(guidance.primaryLinkKind).toBe('modelPage');
    expect(guidance.tokenPageUrl).toBe(HF_TOKENS_URL);
  });

  it('does not misclassify 500 server errors as forbidden', () => {
    const error = createErrorState(
      new Error('Client error: 500'),
      'download',
      'huggingface',
    );

    expect(error.code).toBe('server');
    const guidance = classifyHfAccessError(error, {
      hasToken: true,
      tokenEnabled: true,
      model: {hfUrl: 'https://huggingface.co/test/model'},
    });
    expect(guidance.kind).toBe('other');
  });

  it('resolves model page URL from hfUrl, repo, or valid owner/repo modelId', () => {
    expect(hfModelPageUrl({hfUrl: 'https://huggingface.co/a/b'})).toBe(
      'https://huggingface.co/a/b',
    );
    expect(hfModelPageUrl({repo: 'Qwen/Qwen3-4B-GGUF'})).toBe(
      'https://huggingface.co/Qwen/Qwen3-4B-GGUF',
    );
    expect(hfModelPageUrl(undefined, 'not-a-repo')).toBeUndefined();
  });

  it('resolves model page URL when Model stores author and bare repo separately or passes a file-level modelId', () => {
    expect(
      hfModelPageUrl({
        author: 'meta-llama',
        repo: 'Llama-3.2-3B-Instruct',
      }),
    ).toBe('https://huggingface.co/meta-llama/Llama-3.2-3B-Instruct');

    expect(
      hfModelPageUrl({
        repo: 'Llama-3.2-3B-Instruct',
        hfModel: {id: 'meta-llama/Llama-3.2-3B-Instruct'},
      }),
    ).toBe('https://huggingface.co/meta-llama/Llama-3.2-3B-Instruct');

    expect(
      hfModelPageUrl(
        undefined,
        'meta-llama/Llama-3.2-3B-Instruct/Llama-3.2-3B-Instruct-Q4_K_M.gguf',
      ),
    ).toBe('https://huggingface.co/meta-llama/Llama-3.2-3B-Instruct');

    expect(hfModelPageUrl({repo: '../..'})).toBeUndefined();
    expect(hfModelPageUrl(undefined, './secret')).toBeUndefined();
  });
});
