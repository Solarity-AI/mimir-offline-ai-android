// Sending: the options of a send, what the model gets for a question and the
// empty answer row a run writes to.

import {toJS} from 'mobx';
import {localHistory} from '../../services/context/localHistory';
import {isInterruptedReply} from '../../services/templates/chatReply';
import {chatSessionStore, modelStore, serverStore, uiStore} from '../../store';
import {
  clampEffort,
  resolveReasoningCapability,
} from '../../utils/reasoningCapability';
import {
  MessageType,
  ModelOrigin,
  User,
  type ChatMessage,
} from '../../utils/types';
import {createMultimodalWarning} from '../../utils/errors';
import {withMakerSampling} from '../../utils/makerSampling';
import {assembleMessages} from '../../utils/systemPromptResolver';
import {convertToChatMessages, removeThinkingParts} from '../../utils/chat';
import {answerModelFile} from '../../utils/modelHash';
import {vtrace} from '../../utils/voiceTrace';
import {
  toApiCompletionParams,
  CompletionEngine,
  CompletionParams,
} from '../../utils/completionTypes';
import {
  collectSystemPromptFragments,
  seedReadUrlAllowlist,
} from '../../services/talents';
import type {ToolDefinition} from '../../services/talents/types';
import {
  replyStops,
  thinkingBudgetForContext,
  withThinkingBudget,
} from '../../services/templates';
import {
  compactHistory,
  createEngineSummarizer,
  historyMessages,
  summaryBlock,
  toHistoryEntries,
  type CompactHistoryResult,
  type CompactionMemory,
  type TokenCounter,
} from '../../services/context';
import {DEFAULT_MAX_TURNS} from '../../services/agent';

export type UndoneSend = {
  message: MessageType.PartialText;
  sessionId: string;
};

/** What the model gets for a question, or why there is no answer to it. */
export type PreparedPrompt =
  {text: string; metadata: Record<string, unknown>} | {notice: string};

export type SendOptions = {
  /** Never restore a Pal, tool, remote engine or speech in local chat. */
  localChatOnly?: boolean;
  /** The message was spoken in voice mode: both rows are marked, and the
   * reply runs with thinking off. */
  spoken?: boolean;
  /** Receives the assistant turn's id as soon as its row exists. */
  onTurnCreated?: (turnId: string) => void;
  /**
   * Local chat only: makes the text for the model from the question, which the
   * chat shows and keeps as it is. The metadata goes to the answer.
   */
  preparePrompt?: (room: {
    maxTokens: number;
    countTokens: (text: string) => Promise<number>;
    signal: AbortSignal;
  }) => Promise<PreparedPrompt>;
};

/** Only the newest matching, unfinished exchange can be replaced. */
export function savedRetryRows(
  rows: MessageType.Any[],
  userId: string,
  text: string,
  stoppedId?: string,
): string[] {
  const [last, prior] = rows;
  if (!last || last.metadata?.damaged) {
    return [];
  }
  const cut = isInterruptedReply(last, userId);
  const question = cut ? prior : last;
  if (
    question?.type !== 'text' ||
    question.author.id !== userId ||
    question.text !== text ||
    question.metadata?.system ||
    question.metadata?.damaged ||
    question.id === stoppedId
  ) {
    return [];
  }
  return cut ? [last.id, question.id] : [question.id];
}

// What the context policy needs from the send: the hook's per-session
// compaction memory and the leased engine that writes summaries.
type ContextCompactionDeps = {
  localChatOnly: boolean;
  memory: CompactionMemory;
  counter: TokenCounter;
  engine: CompletionEngine;
  signal: AbortSignal;
};

// Template tokens for the generation prompt and the system message frame.
const PROMPT_FRAME_TOKENS = 16;

export const localWindow = () =>
  modelStore.activeModelCaps.effectiveContextLength ??
  modelStore.contextInitParams.n_ctx;

// Offline chat uses the last completed checkpoint. Only the extended
// interface runs its original tool-aware compaction during a send.
const compactForSend = async ({
  rows,
  isMultimodalEnabled,
  systemMessages,
  systemPromptFragments,
  userMessage,
  tools,
  jinja,
  deps,
}: {
  rows: MessageType.Any[];
  isMultimodalEnabled: boolean;
  systemMessages: Array<{role: 'system'; content: string}>;
  systemPromptFragments: string[];
  userMessage: ChatMessage;
  tools: ToolDefinition[];
  jinja: boolean;
  deps: ContextCompactionDeps | undefined;
}): Promise<CompactHistoryResult | undefined> => {
  const model = modelStore.activeModel;
  const nCtx = deps?.localChatOnly
    ? localWindow()
    : modelStore.activeModelCaps.effectiveContextLength;
  const sessionId = chatSessionStore.activeSessionId;
  if (!deps || !model || model.origin === ModelOrigin.REMOTE || !nCtx) {
    return undefined;
  }
  if (!sessionId && !deps.localChatOnly) {
    return undefined;
  }
  try {
    const {counter} = deps;
    const fixedTexts = [
      ...systemMessages.map(msg => msg.content),
      ...systemPromptFragments,
      tools.length > 0 ? JSON.stringify(tools) : '',
    ];
    const fixedCounts = await Promise.all(
      fixedTexts.map(text => counter.countText(text)),
    );
    const fixedTokens =
      fixedCounts.reduce((a, b) => a + b, 0) +
      (await counter.countMessage(userMessage)) +
      PROMPT_FRAME_TOKENS;
    if (deps.localChatOnly) {
      return await localHistory({rows, nCtx, counter, fixedTokens});
    }
    const result = await compactHistory({
      sessionId: sessionId!,
      entries: toHistoryEntries(rows, isMultimodalEnabled),
      fixedTokens,
      nCtx,
      modelParams: model.params,
      counter,
      summarize: createEngineSummarizer(deps.engine, {
        signal: deps.signal,
        stop: replyStops(
          toJS(model.stopWords),
          model.thinkingStartTag,
          model.thinkingEndTag,
        ),
        jinja,
      }),
      memory: deps.memory,
      signal: deps.signal,
    });
    if (result.droppedNow > 0) {
      vtrace('context.compact', {
        action: result.action,
        dropped: result.droppedNow,
        promptTokens: result.promptTokens,
      });
    }
    return result;
  } catch (e) {
    if (deps.localChatOnly) {
      // Never fall back to an unbounded replay on a local device.
      return {
        entries: [],
        summary: '',
        promptTokens: nCtx,
        action: 'slid',
        droppedNow: rows.length,
      };
    }
    if (!deps.signal.aborted) {
      console.warn('[chat] context policy failed; sending full history', e);
    }
    return undefined;
  }
};

// Helper function to prepare completion parameters using OpenAI-compatible
// messages API. Creates the empty `assistant_turn` row up-front so the
// active-vs-persisted predicate sees the right "last message" before the
// run flips to `preparing`.
export const prepareCompletion = async ({
  imageUris,
  message,
  systemMessages,
  contextId,
  assistant,
  conversationIdRef,
  isMultimodalEnabled,
  l10n,
  currentMessages,
  spoken,
  localSettings,
  compaction,
  turn,
}: {
  imageUris: string[];
  message: MessageType.PartialText;
  systemMessages: Array<{role: 'system'; content: string}>;
  contextId: string;
  assistant: User;
  conversationIdRef: string;
  isMultimodalEnabled: boolean;
  l10n: any;
  currentMessages: MessageType.Any[];
  spoken: boolean;
  localSettings?: CompletionParams;
  compaction?: ContextCompactionDeps;
  /** The chat the answer belongs to, when that can be another one by now. */
  turn?: {sessionId: string; metadata: Record<string, unknown>};
}) => {
  const sessionCompletionSettings =
    localSettings ?? (await chatSessionStore.getCurrentCompletionSettings());
  const model = modelStore.activeModel;
  const stopWords =
    model?.origin === ModelOrigin.REMOTE
      ? toJS(model.stopWords)
      : replyStops(
          toJS(model?.stopWords),
          model?.thinkingStartTag,
          model?.thinkingEndTag,
        );

  // Check if we have images and if multimodal is enabled
  const hasImages = imageUris && imageUris.length > 0;

  // Create user message content - use array format only for multimodal,
  // string for text-only.
  let userMessageContent: any;

  if (hasImages && isMultimodalEnabled) {
    userMessageContent = [
      {
        type: 'text',
        text: message.text,
      },
      ...imageUris.map(path => ({
        type: 'image_url',
        image_url: {url: path},
      })),
    ];
  } else {
    userMessageContent = message.text;

    if (hasImages && !isMultimodalEnabled) {
      uiStore.setChatWarning(
        createMultimodalWarning(l10n.chat.multimodalNotEnabled),
      );
    }
  }

  // Talent-contributed system-prompt fragments (e.g. search grounding). Kept on
  // the initial messages array so they persist across every follow-up tool turn.
  const sessionTools =
    (sessionCompletionSettings?.tools as ToolDefinition[] | undefined) ?? [];
  const sessionToolNames = sessionTools.map(tool => tool.function?.name ?? '');
  const systemPromptFragments = collectSystemPromptFragments(sessionToolNames, {
    now: new Date(),
    maxToolTurns: DEFAULT_MAX_TURNS,
  });
  const userMessage: ChatMessage = {role: 'user', content: userMessageContent};

  // Convert chat session messages to llama.rn format. Filtering
  // image-typed messages happens here (multimodal user messages carry
  // their images via imageUris on the Text row, not a separate Image
  // message). AssistantTurn rows pass through to convertToChatMessages,
  // which expands each step into assistant + tool API messages.
  const historyRows = currentMessages.filter(msg => msg.type !== 'image');
  const compacted = await compactForSend({
    rows: historyRows,
    isMultimodalEnabled,
    systemMessages,
    systemPromptFragments,
    userMessage,
    tools: sessionTools,
    jinja: (sessionCompletionSettings as CompletionParams)?.jinja !== false,
    deps: compaction,
  });
  let chatMessages = compacted
    ? historyMessages(compacted.entries)
    : convertToChatMessages(historyRows, isMultimodalEnabled);

  // Strip thinking parts from assistant context if the user opted out.
  const includeThinkingInContext =
    (sessionCompletionSettings as CompletionParams)
      ?.include_thinking_in_context !== false;
  if (!includeThinkingInContext) {
    chatMessages = chatMessages.map(msg => {
      if (msg.role !== 'assistant') {
        return msg;
      }
      const next: ChatMessage = {...msg};
      delete next.reasoning_content;
      if (typeof next.content === 'string') {
        next.content = removeThinkingParts(next.content);
      }
      return next;
    });
  }

  // A summary of compacted turns rides in the one leading system message.
  const messages = assembleMessages(
    systemMessages,
    compacted?.summary
      ? [...systemPromptFragments, summaryBlock(compacted.summary)]
      : systemPromptFragments,
    [...chatMessages, userMessage],
  );

  // Reseed the read_url exfiltration allowlist for this run; the trust policy
  // (which sources count) lives in the talents module.
  seedReadUrlAllowlist(messages, localSettings ? [] : currentMessages);

  const completionParamsWithAppProps = {
    ...withMakerSampling(sessionCompletionSettings, model),
    // A spoken reply must start talking at once, not after a reasoning pass.
    ...(spoken ? {enable_thinking: false, reasoning: {enabled: false}} : {}),
    messages,
    stop: stopWords,
  };

  const cleanCompletionParams = toApiCompletionParams(
    completionParamsWithAppProps as CompletionParams,
  );

  // reasoning_format is always 'auto' for the local (llama.rn) path: a no-op for
  // non-reasoning models and the value that extracts reasoning into
  // reasoning_content instead of leaking raw channel/think markers into content
  // (e.g. gemma-4 emits an empty <|channel>thought block even when thinking is
  // off). On/off is carried solely by enable_thinking. "Off" stays a best-effort
  // hint — it never strips reasoning the model still returns (rendered by
  // ReasoningBlock); separate from include_thinking_in_context, which only
  // governs what prior <think> we SEND.
  const reasoningCapability = resolveReasoningCapability(
    modelStore.activeModel,
    serverStore.remoteReasoning,
  );
  const isReasoningCapable = reasoningCapability.isReasoning !== 'no';
  cleanCompletionParams.reasoning_format = 'auto';
  // The enable_thinking:false hint only matters for reasoning-capable models;
  // a non-reasoning model would just ignore it.
  if (isReasoningCapable && !cleanCompletionParams.enable_thinking) {
    cleanCompletionParams.chat_template_kwargs = {
      ...cleanCompletionParams.chat_template_kwargs,
      enable_thinking: false,
    };
  }
  // Graded effort (gpt-oss-style): carried by the resolver-populated intent.
  // The stored effort may be another model's; clamp it on the intent, which
  // the remote engines read too.
  if (cleanCompletionParams.reasoning) {
    cleanCompletionParams.reasoning = {
      ...cleanCompletionParams.reasoning,
      effort: clampEffort(
        cleanCompletionParams.reasoning.effort,
        reasoningCapability.effortValues,
      ),
    };
  }
  const reasoningEffort = cleanCompletionParams.reasoning?.effort;
  if (reasoningEffort) {
    cleanCompletionParams.chat_template_kwargs = {
      ...cleanCompletionParams.chat_template_kwargs,
      reasoning_effort: reasoningEffort,
    };
  }
  // Thinking budget: a local reply that has not closed its thinking block
  // after the budget gets it closed and is asked for the answer (llama.rn
  // enforces it natively). Set even with thinking off, since some templates
  // open the block in the prompt regardless. Remote engines never read it.
  // The default scales with the room the prompt leaves in the context.
  const budgetedParams =
    modelStore.activeModel?.origin === ModelOrigin.REMOTE
      ? cleanCompletionParams
      : withThinkingBudget(
          cleanCompletionParams,
          thinkingBudgetForContext(
            modelStore.activeModelCaps.effectiveContextLength,
            compacted?.promptTokens,
          ),
        );

  // Create the empty AssistantTurn row in the store BEFORE the run
  // flips agentUiState.status to `preparing` so the active-vs-persisted
  // predicate (last message AND status in active set) sees a coherent
  // state from the very first frame.
  const createdAt = Date.now();
  const modelFile = answerModelFile(model);
  const emptyTurn: MessageType.AssistantTurn = {
    author: assistant,
    createdAt,
    id: '', // populated by addMessageToCurrentSession
    type: 'assistant_turn',
    steps: [],
    metadata: {
      contextId,
      conversationId: conversationIdRef,
      // copyable is intentionally absent here: the turn footer's copy
      // button renders iff metadata.copyable is set, and at this point
      // the turn has nothing worth copying yet. It is set later at
      // run_finished (success/maxTurns) or at the abort catch path with
      // partial content.
      multimodal: hasImages,
      ...(modelFile ? {modelFile} : {}),
      ...(spoken ? {spoken: true} : {}),
      ...turn?.metadata,
    },
  };

  if (turn) {
    await chatSessionStore.addMessageToSession(turn.sessionId, emptyTurn);
  } else {
    await chatSessionStore.addMessageToCurrentSession(emptyTurn);
  }

  const messageInfo = {
    createdAt,
    id: emptyTurn.id, // set by addMessageToCurrentSession
    sessionId: turn?.sessionId ?? chatSessionStore.activeSessionId!,
  };

  const contextSize = modelStore.activeModelCaps.effectiveContextLength;
  return {
    cleanCompletionParams: budgetedParams,
    messageInfo,
    room: contextSize
      ? Math.max(0, contextSize - (compacted?.promptTokens ?? 0))
      : undefined,
  };
};
