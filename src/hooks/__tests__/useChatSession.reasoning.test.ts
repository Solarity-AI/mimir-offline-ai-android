import {LlamaContext} from 'llama.rn';
import {renderHook, act} from '@testing-library/react-native';

import {textMessage} from '../../../jest/fixtures';
import {sessionFixtures} from '../../../jest/fixtures/chatSessions';
import {
  mockDefaultCompletionParams,
  mockLlamaContextParams,
  modelsList,
} from '../../../jest/fixtures/models';

import {useChatSession} from '../useChatSession';
import {
  DEFAULT_THINKING_BUDGET_TOKENS,
  THINKING_BUDGET_MESSAGE,
} from '../../services/templates';
import {LIBRARY_CATALOG} from '../../utils/libraryCatalog';
import {ModelOrigin} from '../../utils/types';

import {chatSessionStore, modelStore, palStore, serverStore} from '../../store';

jest.mock('../../config/features', () => ({EXTENDED_UI: true}));

const mockAssistant = {id: 'assistant-1'};

// Capture the params handed to the engine so we can assert the reasoning wire.
const captureCompletionParams = (): {current: any} => {
  const captured: {current: any} = {current: undefined};
  if (modelStore.context) {
    modelStore.context.completion = jest
      .fn()
      .mockImplementation((params, _onData) => {
        captured.current = params;
        return Promise.resolve({
          text: 'ok',
          content: 'ok',
          timings: {total: 100},
        });
      });
  }
  return captured;
};

const setSettings = (overrides: Record<string, any>) => {
  (
    chatSessionStore.getCurrentCompletionSettings as jest.Mock
  ).mockResolvedValue({...mockDefaultCompletionParams, ...overrides});
};

beforeEach(() => {
  jest.clearAllMocks();
  palStore.pals = [] as any;
  chatSessionStore.sessions = sessionFixtures as any;
  chatSessionStore.activeSessionId = 'session-1';
  modelStore.models = modelsList as any;
  modelStore.activeModelId = undefined;
  modelStore.context = new LlamaContext(mockLlamaContextParams);
  modelStore.engine = {
    completion: jest.fn((params, onData) =>
      modelStore.context!.completion(params, onData),
    ),
    stopCompletion: jest.fn(async () => {
      await modelStore.context?.stopCompletion();
    }),
  } as any;
  serverStore.remoteReasoning = {};
});

jest
  .spyOn(require('../../utils/chat'), 'applyChatTemplate')
  .mockImplementation(async () => 'mocked prompt');

const send = async () => {
  const {result} = renderHook(() =>
    useChatSession({current: null}, textMessage.author, mockAssistant),
  );
  await act(async () => {
    await result.current.handleSendPress(textMessage);
  });
};

describe("useChatSession and the maker's sampling values", () => {
  const load = (origin: ModelOrigin) => {
    const entry = LIBRARY_CATALOG.find(m => m.sampler?.temperature === 0.1)!;
    const model = {...(modelsList as any)[0], origin, hash: entry.sha256};
    modelStore.models = [model] as any;
    modelStore.activeModelId = model.id;
  };

  it('keeps a value the user or the pal chose and takes the rest from the maker', async () => {
    setSettings({temperature: 0.3});
    load(ModelOrigin.HF);
    const captured = captureCompletionParams();
    await send();
    expect(captured.current).toMatchObject({
      temperature: 0.3,
      top_k: 50,
      penalty_repeat: 1.1,
    });
  });

  it('sends a model on a server the saved settings', async () => {
    setSettings({});
    load(ModelOrigin.REMOTE);
    const captured = captureCompletionParams();
    await send();
    expect(captured.current).toMatchObject({
      temperature: mockDefaultCompletionParams.temperature,
      top_k: mockDefaultCompletionParams.top_k,
      penalty_repeat: mockDefaultCompletionParams.penalty_repeat,
    });
  });
});

describe('useChatSession reasoning wire (local)', () => {
  it('axis-1 ON keeps reasoning_format auto, no enable_thinking kwarg', async () => {
    setSettings({enable_thinking: true});
    const captured = captureCompletionParams();
    await send();
    expect(captured.current.reasoning_format).toBe('auto');
    expect(
      captured.current.chat_template_kwargs?.enable_thinking,
    ).toBeUndefined();
  });

  it('axis-1 OFF emits enable_thinking:false + reasoning_format auto', async () => {
    setSettings({enable_thinking: false});
    const captured = captureCompletionParams();
    await send();
    expect(captured.current.reasoning_format).toBe('auto');
    expect(captured.current.chat_template_kwargs?.enable_thinking).toBe(false);
  });

  it('non-reasoning model: reasoning_format auto (no-op) but no enable_thinking hint', async () => {
    // reasoning_format is always 'auto' (a no-op for non-reasoning models, and
    // the value that prevents raw channel/think markers leaking into content);
    // the enable_thinking:false hint is still withheld from isReasoning:'no'.
    setSettings({enable_thinking: false});
    const model = {
      ...(modelsList as any)[0],
      reasoning: {
        isReasoning: 'no' as const,
        source: 'user' as const,
        supportsEffort: false,
        effortValues: [],
        effortSource: 'none' as const,
      },
    };
    modelStore.models = [model] as any;
    modelStore.activeModelId = model.id;
    const captured = captureCompletionParams();
    await send();
    expect(captured.current.reasoning_format).toBe('auto');
    expect(
      captured.current.chat_template_kwargs?.enable_thinking,
    ).toBeUndefined();
  });

  const useGradedModel = (effortValues: string[]) => {
    const model = {
      ...(modelsList as any)[0],
      reasoning: {
        isReasoning: 'yes' as const,
        source: 'user' as const,
        supportsEffort: effortValues.length > 0,
        effortValues,
        effortSource: 'user' as const,
      },
    };
    modelStore.models = [model] as any;
    modelStore.activeModelId = model.id;
  };

  it('axis-2 effort emits chat_template_kwargs.reasoning_effort', async () => {
    setSettings({
      enable_thinking: true,
      reasoning: {enabled: true, effort: 'high'},
    });
    useGradedModel(['low', 'medium', 'high']);
    const captured = captureCompletionParams();
    await send();
    expect(captured.current.chat_template_kwargs?.reasoning_effort).toBe(
      'high',
    );
  });

  it('sends an unsupported stored effort as the nearest lower supported one', async () => {
    setSettings({
      enable_thinking: true,
      reasoning: {enabled: true, effort: 'xhigh'},
    });
    useGradedModel(['low', 'medium', 'high']);
    const captured = captureCompletionParams();
    await send();
    expect(captured.current.chat_template_kwargs?.reasoning_effort).toBe(
      'high',
    );
    expect(captured.current.reasoning).toEqual({
      enabled: true,
      effort: 'high',
    });
  });

  it('sends no effort to a model that does not grade effort', async () => {
    setSettings({
      enable_thinking: true,
      reasoning: {enabled: true, effort: 'xhigh'},
    });
    useGradedModel([]);
    const captured = captureCompletionParams();
    await send();
    expect(
      captured.current.chat_template_kwargs?.reasoning_effort,
    ).toBeUndefined();
    expect(captured.current.reasoning).toEqual({enabled: true});
  });

  it('does not strip reasoning: no removeThinkingParts on displayed output (include_thinking unchanged)', async () => {
    // include_thinking_in_context controls only the SENT context; with it left
    // at its default (true) the assistant content is forwarded untouched.
    setSettings({enable_thinking: false, include_thinking_in_context: true});
    const captured = captureCompletionParams();
    await send();
    // No client-side reasoning-display suppression is added to the params.
    expect(captured.current).not.toHaveProperty('strip_reasoning');
    expect(captured.current.reasoning_format).toBe('auto');
  });

  it('strips reasoning_content and inline thinking tags when include_thinking_in_context is false', async () => {
    setSettings({include_thinking_in_context: false});
    const sessionWithThinking = {
      ...(sessionFixtures as any)[0],
      id: 'session-1',
      messages: [
        {
          id: 'turn-1',
          type: 'assistant_turn',
          author: mockAssistant,
          createdAt: 1,
          steps: [
            {
              content: '<think>inline thought</think>Final answer.',
              reasoningContent: 'separate native reasoning',
            },
          ],
          metadata: {},
        },
      ],
    };
    chatSessionStore.sessions = [sessionWithThinking] as any;
    const origActive = chatSessionStore.currentSessionMessages;
    Object.defineProperty(chatSessionStore, 'currentSessionMessages', {
      configurable: true,
      get: () => sessionWithThinking.messages,
    });
    const captured = captureCompletionParams();
    try {
      await send();
      const assistantMsg = captured.current.messages.find(
        (m: any) => m.role === 'assistant',
      );
      expect(assistantMsg).toBeDefined();
      expect(assistantMsg.content).toBe('Final answer.');
      expect(assistantMsg.reasoning_content).toBeUndefined();
      expect('reasoning_content' in assistantMsg).toBe(false);
    } finally {
      Object.defineProperty(chatSessionStore, 'currentSessionMessages', {
        configurable: true,
        value: origActive,
        writable: true,
      });
    }
  });
});

describe('useChatSession thinking budget (local)', () => {
  it('caps thinking at the default budget', async () => {
    setSettings({enable_thinking: true});
    const captured = captureCompletionParams();
    await send();
    expect(captured.current.thinking_budget_tokens).toBe(
      DEFAULT_THINKING_BUDGET_TOKENS,
    );
    expect(captured.current.thinking_budget_message).toBe(
      THINKING_BUDGET_MESSAGE,
    );
  });

  it('keeps a budget the session already set', async () => {
    setSettings({enable_thinking: true, thinking_budget_tokens: 512});
    const captured = captureCompletionParams();
    await send();
    expect(captured.current.thinking_budget_tokens).toBe(512);
  });

  it('keeps the budget with thinking off, for templates that think anyway', async () => {
    setSettings({enable_thinking: false});
    const captured = captureCompletionParams();
    await send();
    expect(captured.current.thinking_budget_tokens).toBe(
      DEFAULT_THINKING_BUDGET_TOKENS,
    );
  });

  it('sends no budget when the session turned it off', async () => {
    setSettings({enable_thinking: true, thinking_budget_tokens: -1});
    const captured = captureCompletionParams();
    await send();
    expect(captured.current).not.toHaveProperty('thinking_budget_tokens');
    expect(captured.current).not.toHaveProperty('thinking_budget_message');
  });

  it('sends no budget to a remote model', async () => {
    setSettings({enable_thinking: true});
    const model = {
      ...(modelsList as any)[0],
      id: 'remote-1',
      origin: ModelOrigin.REMOTE,
    };
    modelStore.models = [model] as any;
    modelStore.activeModelId = model.id;
    const captured = captureCompletionParams();
    await send();
    expect(captured.current).not.toHaveProperty('thinking_budget_tokens');
  });
});

describe('useChatSession learn-from-stream', () => {
  it('records reasoning observed on the first reasoning token', async () => {
    setSettings({enable_thinking: true});
    const spy = jest.spyOn(modelStore, 'recordReasoningObserved');
    // Active model whose resolver says not-yes (unknown), so the learn path fires.
    const model = {...(modelsList as any)[0], reasoning: undefined};
    modelStore.models = [model] as any;
    modelStore.activeModelId = model.id;
    if (modelStore.context) {
      modelStore.context.completion = jest
        .fn()
        .mockImplementation((_params, onData) => {
          onData?.({token: 'x', reasoning_content: 'thinking...'});
          return Promise.resolve({text: 'ok', content: 'ok', timings: {}});
        });
    }
    await send();
    expect(spy).toHaveBeenCalledWith(model.id);
    spy.mockRestore();
  });
});
