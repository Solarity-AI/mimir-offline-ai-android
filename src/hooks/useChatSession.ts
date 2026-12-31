import React, {useRef} from 'react';
import {AccessibilityInfo, AppState} from 'react-native';

import {toJS} from 'mobx';
import type {JinjaFormattedChatResult} from 'llama.rn';

import {advanceSummary, localHistory} from '../services/context/localHistory';
import {afterAnswer, cancelIdleChat} from '../services/context/idleChat';
import {
  finishFirstExchange,
  generateTitle,
  startTitle,
} from '../services/context/chatTitle';
import {speechWrittenDown} from '../services/voice/speechWrittenDown';
import {EXTENDED_UI} from '../config/features';
import {defaultCompletionParams} from '../utils/completionSettingsVersions';
import {localChatEngine} from '../services/templates/localChat';
import {isInterruptedReply} from '../services/templates/chatReply';
import {randId} from '../utils';
import {L10nContext} from '../utils';
import {
  chatSessionStore,
  modelStore,
  NEW_SESSION_TITLE,
  palStore,
  serverStore,
  ttsStore,
  uiStore,
} from '../store';
import type {GenerationLease} from '../store/generationLease';
import type {PersistedTurnTimings} from '../utils/completionTypes';
import {
  clampEffort,
  resolveReasoningCapability,
} from '../utils/reasoningCapability';

import {
  MessageType,
  ModelOrigin,
  User,
  type AgentToolCall,
  type ChatMessage,
} from '../utils/types';
import {
  RemoteModelNotReadyError,
  RemoteModelRequestWithdrawnError,
  createMultimodalWarning,
} from '../utils/errors';
import {routerFailureMessage} from '../utils/routerCopy';
import {
  assembleMessages,
  resolveSystemMessages,
} from '../utils/systemPromptResolver';
import {
  convertToChatMessages,
  removeThinkingParts,
  visibleStepContent,
} from '../utils/chat';
import {acquireKeepAwake} from '../utils/keepAwake';
import {vtrace} from '../utils/voiceTrace';
import {LLAMARN_ERROR_PATTERNS} from '../utils/llamaRnErrors';
import {withMakerSampling} from '../utils/makerSampling';
import {
  toApiCompletionParams,
  ApiCompletionParams,
  CompletionEngine,
  CompletionParams,
  CompletionResult,
  CompletionResultSnapshot,
} from '../utils/completionTypes';
import {
  collectSystemPromptFragments,
  seedReadUrlAllowlist,
  talentRegistry,
} from '../services/talents';
import type {ToolDefinition} from '../services/talents/types';
import {
  replyStops,
  thinkingBudgetForContext,
  withThinkingBudget,
} from '../services/templates';
import {
  compactHistory,
  createEngineSummarizer,
  createTokenCounter,
  historyMessages,
  LOCAL_HISTORY_SHARE,
  summaryBlock,
  toHistoryEntries,
  type CompactHistoryResult,
  type CompactionMemory,
  type TokenCounter,
} from '../services/context';
import {
  agentStateReducer,
  createTriggerMarkerCache,
  DEFAULT_MAX_TURNS,
  initialAgentUiState,
  runAgent,
  type AgentEvent,
  type AgentUiState,
  type TokenDelta,
} from '../services/agent';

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

const localWindow = () =>
  modelStore.activeModelCaps.effectiveContextLength ??
  modelStore.contextInitParams.n_ctx;

// Offline chat uses the last completed checkpoint. Only the extended
// interface runs its original tool-aware compaction during a send.
const compactForSend = async ({
  sessionId,
  rows,
  isMultimodalEnabled,
  systemMessages,
  systemPromptFragments,
  userMessage,
  tools,
  jinja,
  deps,
}: {
  sessionId: string;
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
      sessionId,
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
const prepareCompletion = async ({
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
  sessionId,
  turnMetadata,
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
  sessionId: string;
  turnMetadata?: Record<string, unknown>;
}) => {
  const sessionCompletionSettings =
    localSettings ??
    (sessionId && sessionId !== chatSessionStore.activeSessionId
      ? await chatSessionStore.resolveCompletionSettings(
          sessionId,
          chatSessionStore.sessions.find(s => s.id === sessionId)?.activePalId,
        )
      : await chatSessionStore.getCurrentCompletionSettings());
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
    sessionId,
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
      ...(spoken ? {spoken: true} : {}),
      ...turnMetadata,
    },
  };

  if (turnMetadata || sessionId !== chatSessionStore.activeSessionId) {
    await chatSessionStore.addMessageToSession(sessionId, emptyTurn);
  } else {
    await chatSessionStore.addMessageToCurrentSession(emptyTurn);
  }

  const messageInfo = {
    createdAt,
    id: emptyTurn.id,
    sessionId,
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

// Per-run TTS streaming state. The runner emits content/reasoning
// CUMULATIVE PER STEP on each `token` event (mirroring llama.rn's
// callback semantics); the TTS streaming hooks expect per-call deltas,
// so we diff cumulative against `prev*` (reset at each step) and
// forward only the new substring.
// Carried in ctx so a single run keeps a coherent audio stream.
type TtsRunState = {
  // Snapshot of ttsStore.streamsReplies at run start; gates the per-chunk
  // TTS hook. Per-run so mid-stream toggles don't flicker audio.
  enabled: boolean;
  started: boolean;
  mayEcho: boolean;
  prevContent: string;
  prevReasoning: string;
  stepMode: 'undecided' | 'streaming' | 'held';
  spokeAny: boolean;
};

const TTS_STEP_SEPARATOR = '\n\n';

function decideTtsStepMode(
  content: string,
  mayEcho: boolean,
): TtsRunState['stepMode'] {
  const firstChar = content.trimStart()[0];
  if (!firstChar) {
    return 'undecided';
  }
  return mayEcho && (firstChar === '{' || firstChar === '`')
    ? 'held'
    : 'streaming';
}

function spokenChunk(
  tts: TtsRunState,
  text: string,
  isStepStart: boolean,
): string {
  const chunk = isStepStart && tts.spokeAny ? TTS_STEP_SEPARATOR + text : text;
  tts.spokeAny = true;
  return chunk;
}

// Echo-shaped steps are held until step_finished, where the tool calls
// that decide visibility land; every other step streams per token.
function forwardTokenToTts(
  messageId: string,
  delta: TokenDelta,
  tts: TtsRunState,
): void {
  const cumulativeContent = delta.content ?? tts.prevContent;
  const cumulativeReasoning = delta.reasoningContent ?? tts.prevReasoning;
  if (!tts.started && (delta.content || delta.reasoningContent)) {
    tts.started = true;
    ttsStore.onAssistantMessageStart(messageId);
  }
  if (tts.stepMode === 'undecided') {
    tts.stepMode = decideTtsStepMode(cumulativeContent, tts.mayEcho);
  }
  if (tts.stepMode === 'held') {
    tts.prevContent = cumulativeContent;
  }
  const contentDelta =
    tts.stepMode === 'streaming' &&
    cumulativeContent.length > tts.prevContent.length
      ? cumulativeContent.slice(tts.prevContent.length)
      : '';
  const reasoningDelta =
    cumulativeReasoning.length > tts.prevReasoning.length
      ? cumulativeReasoning.slice(tts.prevReasoning.length)
      : '';
  if (!contentDelta && !reasoningDelta) {
    return;
  }
  const contentChunk = contentDelta
    ? spokenChunk(tts, contentDelta, tts.prevContent === '')
    : '';
  if (tts.stepMode === 'streaming') {
    tts.prevContent = cumulativeContent;
  }
  tts.prevReasoning = cumulativeReasoning;
  ttsStore.onAssistantMessageChunk(
    messageId,
    contentChunk,
    reasoningDelta || undefined,
  );
}

function releaseHeldStepToTts(
  messageId: string,
  toolCalls: AgentToolCall[] | undefined,
  tts: TtsRunState,
): void {
  const visible = visibleStepContent({content: tts.prevContent, toolCalls});
  if (visible) {
    ttsStore.onAssistantMessageChunk(
      messageId,
      spokenChunk(tts, visible, true),
      undefined,
    );
  }
}

// Normalise a finished turn's result into the snapshot the banner reads.
// `contextFull` is frozen here as the OR of the native full/truncated flags
// and (remote only) a 'length' finish reason derived from `stopped_limit`.
function deriveSnapshotFromResult(
  result: CompletionResult,
  isRemote: boolean,
): CompletionResultSnapshot {
  // Without a prompt term the total is a predicted-only tally, which is not an
  // occupancy number on either path.
  const used =
    result.tokens_evaluated === undefined
      ? undefined
      : result.tokens_evaluated + (result.tokens_predicted ?? 0);
  // Local turns set context_full/truncated directly; finishReason only bridges
  // the remote engine's signal (stopped_limit) into the OR predicate below, so
  // it is intentionally remote-only.
  const finishReason =
    isRemote && result.stopped_limit === 1 ? 'length' : undefined;
  const contextFull =
    result.context_full === true ||
    result.truncated === true ||
    finishReason === 'length';
  return {
    content: result.content,
    reasoning_content: result.reasoning_content,
    used,
    contextFull,
    tokensPredicted: result.tokens_predicted,
    finishReason,
    isRemote,
  };
}

// A limit on visible answer tokens is intentional. Hitting the native
// backstop before leaving the thinking channel is a different outcome.
const cutDuringThinking = (result: CompletionResult) =>
  !!result.reasoning_content?.trim() &&
  !result.content?.trim() &&
  (result.stopped_limit === 1 || result.context_full || result.truncated);

/**
 * Map a single AgentEvent into the corresponding store mutation(s).
 * Free of business logic — every event maps to a known action surface
 * on `chatSessionStore`. This is the only place inside the run
 * lifecycle that writes to the store. The reducer
 * (`agentStateReducer`) updates `agentUiState` separately.
 */
async function applyEventToStore(
  event: AgentEvent,
  ctx: {
    messageId: string;
    sessionId: string;
    completionStartTime: number;
    timeToFirstTokenMs: {value: number | null};
    hasImages: boolean;
    isMultimodalEnabled: boolean;
    tts: TtsRunState;
    stopped: boolean;
    localChatOnly: boolean;
  },
): Promise<void> {
  switch (event.type) {
    case 'run_started':
      // Status flip happens in the reducer; the empty AssistantTurn
      // already exists (created in prepareCompletion). Nothing else to
      // persist here — the message was added before the run started.
      return;
    case 'step_started':
      if (ctx.tts.enabled) {
        ctx.tts.prevContent = '';
        ctx.tts.prevReasoning = '';
        ctx.tts.stepMode = 'undecided';
      }
      await chatSessionStore.pushAgentStep(ctx.messageId, ctx.sessionId, {
        partial: true,
      });
      return;
    case 'token': {
      const hasFirstTokenSignal = !!(
        event.delta.content || event.delta.reasoningContent
      );
      if (ctx.timeToFirstTokenMs.value === null && hasFirstTokenSignal) {
        ctx.timeToFirstTokenMs.value = Date.now() - ctx.completionStartTime;
      }
      if (!modelStore.isStreaming) {
        modelStore.setIsStreaming(true);
      }
      // Learn-from-stream: the first time a model emits reasoning while the
      // resolver does not already know it reasons, persist the learned flag so
      // the pill becomes reachable on the next render. The store writer is
      // idempotent and never downgrades a user/learned 'yes'.
      if (
        event.delta.reasoningContent &&
        event.delta.reasoningContent.length > 0
      ) {
        const activeModel = modelStore.activeModel;
        if (
          activeModel &&
          resolveReasoningCapability(activeModel, serverStore.remoteReasoning)
            .isReasoning !== 'yes'
        ) {
          modelStore.recordReasoningObserved(activeModel.id);
        }
      }
      // Wrapped so a TTS failure cannot kill the completion stream.
      if (ctx.tts.enabled) {
        try {
          forwardTokenToTts(ctx.messageId, event.delta, ctx.tts);
        } catch (ttsErr) {
          console.warn('[useChatSession] TTS stream hook failed:', ttsErr);
        }
      }
      // Per-token writes go through the throttled streaming path so
      // they coalesce. Only forward fields that were actually present in
      // this delta to avoid clobbering existing content with empty.
      // toolCalls are not written here — the reducer still consumes
      // `event.delta.toolCalls` for pendingTalentNames, but the
      // canonical step.toolCalls write happens after step_finished via
      // appendToolCall so ids match outcomes by construction.
      const partial: Partial<MessageType.AssistantTurn['steps'][number]> = {};
      if (event.delta.content) {
        partial.content = event.delta.content.replace(/^\s+/, '');
      }
      if (event.delta.reasoningContent) {
        partial.reasoningContent = event.delta.reasoningContent;
      }
      if (Object.keys(partial).length > 0) {
        chatSessionStore.updateActiveStepStreaming(
          ctx.messageId,
          ctx.sessionId,
          partial,
        );
      }
      return;
    }
    case 'marker_seen':
      // Reducer handles status flip; no per-step persistence needed.
      return;
    case 'tool_call_started':
      // Reducer handles status flip; the call payload is already on
      // the active step from the preceding `token` event with toolCalls.
      return;
    case 'tool_call_finished':
      await chatSessionStore.appendToolOutcome(
        ctx.messageId,
        ctx.sessionId,
        event.outcome,
      );
      return;
    case 'step_finished':
      if (ctx.tts.enabled && ctx.tts.stepMode === 'held') {
        try {
          releaseHeldStepToTts(ctx.messageId, event.toolCalls, ctx.tts);
        } catch (ttsErr) {
          console.warn('[useChatSession] TTS stream hook failed:', ttsErr);
        }
      }
      // Land step.toolCalls AFTER step_finished with the runner's
      // authoritative normalized ids so they match outcomes' callIds by
      // construction. Skipped for text-only and final-of-chain steps
      // (no payload attached).
      if (event.toolCalls && event.toolCalls.length > 0) {
        await chatSessionStore.appendToolCall(
          ctx.messageId,
          ctx.sessionId,
          event.toolCalls,
        );
      }
      await chatSessionStore.finalizeActiveStep(ctx.messageId, ctx.sessionId);
      return;
    case 'run_finished': {
      // Final timings + observability for hit-max-turns. Kept here
      // (not in the runner) because timings are an observability
      // concern of the hook, not the runner.
      const finalResult = event.result.finalResult;
      vtrace('run.done', {
        stopped: ctx.stopped,
        tokens: finalResult.tokens_predicted,
        chars: finalResult.content?.length,
        eos: finalResult.stopped_eos,
        limit: finalResult.stopped_limit,
        word: finalResult.stopped_word,
        interrupted: finalResult.interrupted,
      });
      // Device measurement hook (#119): counts only, never message text.
      console.log('[CompletionDone]', {
        chars: finalResult.content?.length ?? 0,
        reasoning_chars: finalResult.reasoning_content?.length ?? 0,
        tokens: finalResult.tokens_predicted,
        tokens_per_second: finalResult.timings?.predicted_per_second,
        eos: finalResult.stopped_eos,
        limit: finalResult.stopped_limit,
        word: finalResult.stopped_word,
        interrupted: finalResult.interrupted,
        stopped: ctx.stopped,
      });
      const snapshot = deriveSnapshotFromResult(
        finalResult,
        modelStore.activeModel?.origin === ModelOrigin.REMOTE,
      );
      const draftTimings =
        finalResult.draft_tokens != null && finalResult.draft_tokens > 0
          ? {
              draft_tokens: finalResult.draft_tokens,
              draft_tokens_accepted: finalResult.draft_tokens_accepted,
            }
          : {};
      const timings: PersistedTurnTimings = {
        ...(finalResult.timings ?? {}),
        time_to_first_token_ms: ctx.timeToFirstTokenMs.value,
        ...draftTimings,
      };
      await chatSessionStore.updateMessage(ctx.messageId, ctx.sessionId, {
        metadata: {
          timings,
          copyable: true,
          multimodal: ctx.hasImages && ctx.isMultimodalEnabled,
          completionResult: snapshot,
          ...(ctx.localChatOnly &&
          (ctx.stopped ||
            finalResult.interrupted ||
            cutDuringThinking(finalResult))
            ? {interrupted: true}
            : {}),
          ...(event.result.hitMaxTurns ? {hitMaxTurns: true} : {}),
        },
      });
      chatSessionStore.recordCompletionSnapshot(snapshot);
      if (snapshot.isRemote) {
        modelStore.reprobeRemoteCapsAfterCompletion();
      }
      if (event.result.hitMaxTurns) {
        console.warn(
          '[useChatSession] agent run hit maxTurns; surfacing last available content',
        );
      }
      if (ctx.localChatOnly) {
        return;
      }
      // Fire TTS auto-speak after the final text is observable. Store
      // enforces auto-speak / voice / idempotency gating internally.
      // A stopped run ends on whatever step it reached, often a tool-call
      // step, so it speaks nothing more; a stop that bypassed
      // handleStopPress (model switch, video Pal) still left its stream open.
      // Wrapped defensively — UI-path errors must not bubble.
      if (ctx.stopped) {
        const playback = ttsStore.playbackState;
        if (
          playback.mode === 'streaming' &&
          playback.messageId === ctx.messageId
        ) {
          ttsStore.stop('run_stopped').catch(ttsErr => {
            console.warn('[useChatSession] TTS stop on abort failed:', ttsErr);
          });
        }
        return;
      }
      try {
        ttsStore.onAssistantMessageComplete(
          ctx.messageId,
          finalResult.text ?? '',
          {hadReasoning: !!finalResult.reasoning_content?.trim()},
        );
      } catch (ttsErr) {
        console.warn('[useChatSession] TTS complete hook failed:', ttsErr);
      }
      return;
    }
    case 'run_failed':
      // Failure handled by the surrounding try/catch in the hook.
      return;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
}

/**
 * Lets queued touches dispatch. Ends at once when `signal` aborts: JS timers
 * do not fire while the app is backgrounded, and a release there waits for
 * this run to drain.
 */
function yieldToTouches(signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted || AppState.currentState === 'background') {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      listener?.remove();
      signal.removeEventListener('abort', done);
      resolve();
    };
    // Home can suspend an already scheduled timer. Drain this yield on exit.
    const listener = AppState.addEventListener('change', done);
    const timer = setTimeout(done, 0);
    signal.addEventListener('abort', done);
  });
}

export type UndoneSend = {
  message: MessageType.PartialText;
  sessionId: string;
};

/** What the model gets for a question, or why there is no answer to it. */
export type PreparedPrompt =
  {text: string; metadata: Record<string, unknown>} | {notice: string};

/** Resolves to undefined as soon as the signal aborts. */
const unlessAborted = <T>(work: Promise<T>, signal: AbortSignal) =>
  new Promise<T | undefined>((resolve, reject) => {
    const stop = () => resolve(undefined);
    if (signal.aborted) {
      stop();
    }
    signal.addEventListener('abort', stop);
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', stop));
  });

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
function savedRetryRows(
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

export const useChatSession = (
  currentMessageInfo: React.MutableRefObject<{
    createdAt: number;
    id: string;
    sessionId: string;
  } | null>,
  user: User,
  assistant: User,
) => {
  const l10n = React.useContext(L10nContext);
  const conversationIdRef = useRef<string>(randId());
  // Trigger-marker cache lifetime is scoped to the hook (useRef). No
  // module-level mutable state — see triggerMarkers.ts contract.
  // Resolved before each runAgent call; the resulting string[] is
  // passed into AgentRunOptions.triggerMarkers so the runner has no
  // direct dependency on the cache, modelStore, or getFormattedChat.
  const triggerCacheRef = useRef(createTriggerMarkerCache());
  // Context policy state, scoped to the hook like the marker cache: the
  // per-session compaction memory, and a token counter per loaded context.
  const compactionMemoryRef = useRef<CompactionMemory>(new Map());
  const tokenCounterRef = useRef<
    {context: unknown; counter: TokenCounter} | undefined
  >(undefined);
  const tokenCounterFor = (context: typeof modelStore.context) => {
    const current = tokenCounterRef.current;
    if (current && current.context === context) {
      return current.counter;
    }
    const tokenize =
      context && typeof context.tokenize === 'function'
        ? (text: string) => context.tokenize(text)
        : undefined;
    const counter = createTokenCounter(tokenize);
    tokenCounterRef.current = {context, counter};
    return counter;
  };
  const leaseRef = useRef<GenerationLease | null>(null);
  /** Distinguish Stop from a model switch or another app interruption. */
  const stoppedLeaseRef = useRef<GenerationLease | null>(null);
  // A manual send after Stop must keep the question the user stopped.
  const lastQuestion = useRef<{id: string; stopped: boolean} | null>(null);
  const stopsBeforeLease = useRef(0);
  /** Remove empty attempts only after a replacement question is saved. */
  const unansweredRef = useRef(
    new Map<string, {text: string; rows: string[]}>(),
  );

  const addMessage = async (message: MessageType.Any) => {
    await chatSessionStore.addMessageToCurrentSession(message);
  };

  const systemRow = (text: string, metadata = {}): MessageType.Text => ({
    author: assistant,
    createdAt: Date.now(),
    id: randId(),
    text,
    type: 'text',
    metadata: {system: true, ...metadata},
  });

  const addSystemMessage = async (text: string, metadata = {}) => {
    await addMessage(systemRow(text, metadata));
  };

  /** No model is loaded. The question has no row yet, so its text goes back. */
  const refuseSend = async (text: string) => {
    const sentFrom = chatSessionStore.activeSessionId;
    await addSystemMessage(l10n.chat.modelNotLoaded);
    // In a new chat the notice makes the chat.
    chatSessionStore.restoreUnsentText(
      sentFrom ?? chatSessionStore.activeSessionId,
      text,
    );
  };

  const handleSendPress = async (
    message: MessageType.PartialText,
    opts: SendOptions = {},
  ): Promise<UndoneSend | undefined> => {
    cancelIdleChat();
    const sentFrom = chatSessionStore.activeSessionId;
    const stopsAtSend = stopsBeforeLease.current;
    if (modelStore.isGenerationBusy) {
      chatSessionStore.setIsStopping(true);
    }
    const lease = await modelStore.acquireGeneration();
    chatSessionStore.setIsStopping(false);
    if (chatSessionStore.activeSessionId !== sentFrom) {
      lease?.end();
      chatSessionStore.restoreUnsentText(sentFrom, message.text);
      return;
    }
    if (!lease) {
      await refuseSend(message.text);
      return;
    }
    leaseRef.current = lease;
    const stopsWhileWaiting = stopsBeforeLease.current - stopsAtSend;
    vtrace('lease.grant', {spoken: !!opts.spoken, stopsWhileWaiting});
    if (stopsWhileWaiting !== 0) {
      stoppedLeaseRef.current = lease;
      lease.abort();
    }

    // Run UI clears on abort, not on drain.
    let uiStopped = false;
    let releaseAwake: (() => void) | undefined;
    const uiStop = () => {
      if (uiStopped) {
        return;
      }
      uiStopped = true;
      modelStore.setInferencing(false);
      modelStore.setIsStreaming(false);
      chatSessionStore.setIsGenerating(false);
      chatSessionStore.setAgentUiState(initialAgentUiState);
      chatSessionStore.setToolCallTokenCount(0);
      releaseAwake?.();
    };
    if (lease.signal.aborted) {
      uiStop();
    } else {
      lease.signal.addEventListener('abort', uiStop);
    }

    try {
      return await sendUnderLease(message, lease, opts, {
        stop: uiStop,
        isStopped: () => uiStopped,
        holdAwake: () => {
          if (!uiStopped) {
            releaseAwake ??= acquireKeepAwake({
              localAnswer: !EXTENDED_UI || !!opts.localChatOnly,
            });
          }
        },
      });
    } finally {
      lease.signal.removeEventListener('abort', uiStop);
      uiStop();
      if (leaseRef.current === lease) {
        leaseRef.current = null;
      }
      lease.end();
    }
  };

  const sendUnderLease = async (
    message: MessageType.PartialText,
    lease: GenerationLease,
    opts: SendOptions,
    runUi: {
      stop: () => void;
      isStopped: () => boolean;
      holdAwake: () => void;
    },
  ): Promise<UndoneSend | undefined> => {
    const engine = lease.engine;
    const localChatOnly = !EXTENDED_UI || !!opts.localChatOnly;
    const stoppedByApp = () =>
      lease.signal.aborted && stoppedLeaseRef.current !== lease;
    const giveBack = (sessionId: string, rows: string[]) => {
      unansweredRef.current.set(sessionId, {text: message.text, rows});
      chatSessionStore.restoreUnsentText(sessionId, message.text);
    };
    if (
      localChatOnly &&
      (!modelStore.context ||
        modelStore.activeRemoteBinding ||
        modelStore.activeModel?.origin === ModelOrigin.REMOTE)
    ) {
      await refuseSend(message.text);
      return;
    }
    const contextId = modelStore.contextId;
    if (!contextId) {
      await refuseSend(message.text);
      return;
    }

    const imageUris = localChatOnly ? undefined : message.imageUris;
    const hasImages = !!(imageUris && imageUris.length > 0);

    const isMultimodalEnabled =
      !localChatOnly && modelStore.activeModelCaps.visionActive;

    // Snapshot the order before adding the new question. Local history reads
    // only visible text, without deep-copying old reasoning or tool results.
    const currentMessages = localChatOnly
      ? chatSessionStore.currentSessionMessages.slice()
      : toJS(chatSessionStore.currentSessionMessages);
    const from = chatSessionStore.activeSessionId;
    const retryRows =
      localChatOnly && from && !unansweredRef.current.has(from)
        ? savedRetryRows(
            currentMessages,
            user.id,
            message.text,
            lastQuestion.current?.stopped ? lastQuestion.current.id : undefined,
          )
        : [];

    const textMessage: MessageType.Text = {
      author: user,
      createdAt: Date.now(),
      id: '',
      text: message.text,
      type: 'text',
      imageUris: hasImages ? imageUris : undefined,
      metadata: {
        contextId,
        conversationId: conversationIdRef.current,
        copyable: true,
        multimodal: hasImages,
        ...(!localChatOnly && opts.spoken ? {spoken: true} : {}),
      },
    };
    const selectedModelId = modelStore.activeModel?.id;
    const firstLocalTurn = localChatOnly && !chatSessionStore.activeSessionId;
    const wasUntitled =
      (chatSessionStore.sessions.find(
        s => s.id === chatSessionStore.activeSessionId,
      )?.title ?? NEW_SESSION_TITLE) === NEW_SESSION_TITLE;
    await addMessage(textMessage);
    // A first question creates its chat. For an existing chat the user may
    // already have opened a different one while the question was saving.
    const answerSessionId = from ?? chatSessionStore.activeSessionId;
    if (!answerSessionId) {
      return;
    }
    const activeSession = chatSessionStore.sessions.find(
      s => s.id === answerSessionId,
    );
    if (
      !activeSession &&
      answerSessionId !== chatSessionStore.activeSessionId
    ) {
      return;
    }
    if (
      from &&
      (retryRows.length || unansweredRef.current.has(from)) &&
      (!textMessage.id || chatSessionStore.activeSessionId !== from)
    ) {
      return;
    }
    lastQuestion.current = {
      id: textMessage.id,
      stopped: stoppedLeaseRef.current === lease,
    };
    if (!lease.signal.aborted) {
      modelStore.setInferencing(true);
      modelStore.setIsStreaming(false);
      chatSessionStore.setIsGenerating(true);
      runUi.holdAwake();
    }

    if (firstLocalTurn && activeSession && selectedModelId) {
      startTitle(activeSession, selectedModelId, message.text);
    }
    if (activeSession) {
      const unanswered = unansweredRef.current.get(activeSession.id);
      unansweredRef.current.delete(activeSession.id);
      if (unanswered && message.text.includes(unanswered.text)) {
        for (const row of unanswered.rows) {
          await chatSessionStore.deleteMessageFromSession(
            activeSession.id,
            row,
          );
        }
      }
    }
    // Before the first work on the model: reading documents, a summary or the
    // answer. A stop ends the wait, and the steps below see the aborted lease.
    await speechWrittenDown(lease);
    const pal =
      !localChatOnly && activeSession?.activePalId
        ? palStore.pals.find(p => p.id === activeSession.activePalId)
        : null;

    let modelMessage = message;
    let turnMetadata: Record<string, unknown> | undefined;
    if (localChatOnly && opts.preparePrompt && activeSession) {
      const sessionId = activeSession.id;
      const prepared = await unlessAborted(
        opts.preparePrompt({
          // The other half is for the system prompt, the chat and the answer.
          maxTokens: Math.floor(localWindow() / 2),
          countTokens: tokenCounterFor(modelStore.context).countText,
          signal: lease.signal,
        }),
        lease.signal,
      );
      // The user can stop, open another chat or delete this one meanwhile.
      if (
        !prepared ||
        lease.signal.aborted ||
        !chatSessionStore.sessions.some(s => s.id === sessionId)
      ) {
        if (stoppedLeaseRef.current !== lease) {
          giveBack(sessionId, [textMessage.id]);
        }
        return;
      }
      if ('notice' in prepared) {
        const notice = systemRow(prepared.notice);
        await chatSessionStore.addMessageToSession(sessionId, notice);
        AccessibilityInfo.announceForAccessibility(prepared.notice);
        giveBack(sessionId, [textMessage.id, notice.id]);
        return;
      }
      modelMessage = {...message, text: prepared.text};
      turnMetadata = prepared.metadata;
    }

    const systemMessages = resolveSystemMessages({
      pal,
      model: modelStore.activeModel,
      // Only the simple chat has a field for it.
      chatPrompt: localChatOnly ? activeSession?.systemPrompt : undefined,
    });

    const savedLimit =
      activeSession?.settingsSource === 'custom'
        ? activeSession.completionSettings?.n_predict
        : undefined;
    const {cleanCompletionParams, messageInfo, room} = await prepareCompletion({
      // Jinja with no template override selects the loaded GGUF's own
      // template in llama.rn. Do not inherit an unrelated model's template.
      localSettings: localChatOnly
        ? {
            ...defaultCompletionParams,
            include_thinking_in_context: false,
            n_predict: savedLimit && savedLimit > 0 ? savedLimit : -1,
          }
        : undefined,
      imageUris: imageUris || [],
      message: modelMessage,
      sessionId: answerSessionId,
      turnMetadata,
      systemMessages,
      contextId,
      assistant,
      conversationIdRef: conversationIdRef.current,
      isMultimodalEnabled,
      l10n,
      currentMessages: retryRows.length
        ? currentMessages.slice(retryRows.length)
        : currentMessages,
      spoken: !localChatOnly && !!opts.spoken,
      compaction: {
        localChatOnly,
        memory: compactionMemoryRef.current,
        counter: tokenCounterFor(modelStore.context),
        engine,
        signal: lease.signal,
      },
    });

    currentMessageInfo.current = messageInfo;
    opts.onTurnCreated?.(messageInfo.id);

    // Allowed talent names for this Pal. The runner rejects any
    // tool call whose function.name isn't in this list.
    const palTalents = (pal?.pact?.talents ?? []).map(t => t.name);

    const completionStartTime = Date.now();
    const timeToFirstTokenMs: {value: number | null} = {value: null};
    let uiState: AgentUiState = initialAgentUiState;

    // Precompute trigger markers via the per-hook cache. We use the
    // CLOSURE form of `getFormattedChat` (NOT `.bind(...)`) because the
    // method is multi-arg and requires `params: {tools, jinja: true}`
    // to populate `grammar_triggers`. A bare bind would call the
    // method with no arguments and silently return empty markers,
    // defeating marker detection. Failure is non-fatal: we fall back
    // to `[]` and let `tool_call_started` drive the UX flip (one beat
    // later) instead of `marker_seen`.
    const tools =
      (cleanCompletionParams.tools as ToolDefinition[] | undefined) ?? [];
    const tts: TtsRunState = {
      enabled: !localChatOnly && ttsStore.streamsReplies,
      started: false,
      mayEcho: tools.length > 0,
      prevContent: '',
      prevReasoning: '',
      stepMode: 'undecided',
      spokeAny: false,
    };
    let triggerMarkers: string[] = [];
    // Marker detection reads `grammar_triggers` from a local Jinja
    // `getFormattedChat` call — only meaningful when a local llama.rn
    // context exists. In server mode (`modelStore.context` undefined)
    // the remote llama.cpp parser handles tool-call detection on its
    // own, so this whole step is skipped. Without the guard the
    // non-null assertion below throws TypeError on every server-mode
    // turn (caught + warned, but noisy).
    const localContext = modelStore.context;
    let availableRoom = room;
    let replyTemplate: JinjaFormattedChatResult | undefined;
    if (localContext && localChatOnly) {
      // Ask the same GGUF formatter as completion() which channel opens
      // the reply. This is needed when a partial parse returns raw text only.
      try {
        // Templates can add substantially more than the per-row estimate.
        // Check the exact rendering and, only on overflow, binary search for
        // the largest suffix of whole turns that still leaves reply space.
        const full = cleanCompletionParams.messages ?? [];
        const prefix = full[0]?.role === 'system' ? full.slice(0, 1) : [];
        const starts = full.flatMap((msg, i) =>
          msg.role === 'user' ? [i] : [],
        );
        const nCtx = localWindow();
        let low = 0;
        let high = starts.length - 1;
        let index = 0;
        while (low <= high && !lease.signal.aborted) {
          const candidate =
            index === 0 ? full : [...prefix, ...full.slice(starts[index])];
          const formatted = await localContext.getFormattedChat(
            candidate,
            undefined,
            {
              jinja: true,
              enable_thinking: cleanCompletionParams.enable_thinking,
              reasoning_format: 'auto',
              chat_template_kwargs: cleanCompletionParams.chat_template_kwargs,
            },
          );
          const used =
            formatted?.prompt && localContext.tokenize
              ? (await localContext.tokenize(formatted.prompt))?.tokens?.length
              : undefined;
          if (
            !used ||
            used <= nCtx * LOCAL_HISTORY_SHARE ||
            index === starts.length - 1
          ) {
            replyTemplate = formatted;
            cleanCompletionParams.messages = candidate;
            if (used) {
              availableRoom = Math.max(0, nCtx - used);
            }
            high = index - 1;
          } else {
            low = index + 1;
          }
          index = Math.floor((low + high) / 2);
        }
      } catch {
        // Let completion report an actual template error through the usual path.
      }
    } else if (localContext) {
      try {
        triggerMarkers = await triggerCacheRef.current.getMarkers(
          String(localContext.id),
          tools,
          () =>
            localContext.getFormattedChat(
              cleanCompletionParams.messages ?? [],
              undefined,
              {tools: cleanCompletionParams.tools, jinja: true},
            ) as Promise<JinjaFormattedChatResult>,
        );
      } catch (e) {
        console.warn('[chat] trigger marker compute failed; falling back', e);
      }
    }

    let undone: UndoneSend | undefined;
    let answered = false;
    const rememberInterruption = () => {
      if (!answered) {
        unansweredRef.current.set(messageInfo.sessionId, {
          text: message.text,
          rows: [textMessage.id, messageInfo.id],
        });
      }
    };
    try {
      const activeModel = modelStore.activeModel;
      const mayThink =
        !!activeModel?.thinkingStartTag ||
        resolveReasoningCapability(activeModel, serverStore.remoteReasoning)
          .isReasoning !== 'no';
      const events = runAgent({
        engine:
          localContext &&
          activeModel?.origin !== ModelOrigin.REMOTE &&
          tools.length === 0
            ? localChatEngine(engine, {
                signal: lease.signal,
                mayThink,
                room: availableRoom,
                template: replyTemplate,
                tokenizer: localContext,
              })
            : engine,
        initialParams: cleanCompletionParams as ApiCompletionParams,
        allowedTalentNames: palTalents,
        talentLookup: name => talentRegistry.get(name),
        triggerMarkers,
        messageId: messageInfo.id,
        signal: lease.signal,
      });

      // The chunk-cycle would otherwise run entirely via microtask
      // resumption from queue.next(), starving the macrotask queue
      // where touch events ride — Stop taps could sit for tens of
      // seconds during long streams. A setTimeout(_, 0) yield every
      // YIELD_INTERVAL_MS lets touches dispatch. The yield also
      // decouples native production from consumption, so a backlog
      // can grow on fast models; the abort guard below drops queued
      // token events on stop while lifecycle events still run.
      let lastYieldTs = performance.now();
      const YIELD_INTERVAL_MS = 100;

      // Bucket the tool-token counter: PendingIndicator hides counts
      // below 10, so publish every increment up to 10, then only on
      // bucket boundaries. Drops the indicator's re-render rate by
      // ~10× without visible loss.
      let toolCallTokensRaw = 0;
      const TOOL_TOKEN_BUCKET = 10;

      for await (const event of events) {
        if (lease.signal.aborted && event.type === 'token') {
          continue;
        }

        // Reference guard before MobX write: deep observables wrap
        // values in a proxy, so equality inside the setter can't see
        // "same object". The reducer returns the input ref when nothing
        // changed; without this guard every event still publishes.
        const nextUiState = agentStateReducer(uiState, event);
        if (nextUiState !== uiState) {
          uiState = nextUiState;
          if (!runUi.isStopped()) {
            chatSessionStore.setAgentUiState(nextUiState);
          }
        }

        switch (event.type) {
          case 'run_started':
          case 'step_started':
          case 'tool_call_started':
          case 'run_finished':
          case 'run_failed':
            toolCallTokensRaw = 0;
            if (!runUi.isStopped()) {
              chatSessionStore.setToolCallTokenCount(0);
            }
            break;
          case 'token':
            answered ||= !!event.delta.content;
            if (event.delta.toolCalls && event.delta.toolCalls.length > 0) {
              toolCallTokensRaw += 1;
              if (
                toolCallTokensRaw < TOOL_TOKEN_BUCKET ||
                toolCallTokensRaw % TOOL_TOKEN_BUCKET === 0
              ) {
                chatSessionStore.setToolCallTokenCount(toolCallTokensRaw);
              }
            }
            break;
          default:
            break;
        }

        await applyEventToStore(event, {
          messageId: messageInfo.id,
          sessionId: messageInfo.sessionId,
          completionStartTime,
          timeToFirstTokenMs,
          hasImages,
          isMultimodalEnabled,
          tts,
          stopped: lease.signal.aborted,
          localChatOnly,
        });

        if (performance.now() - lastYieldTs >= YIELD_INTERVAL_MS) {
          await yieldToTouches(lease.signal);
          lastYieldTs = performance.now();
        }

        if (
          localChatOnly &&
          event.type === 'run_finished' &&
          !lease.signal.aborted &&
          !event.result.finalResult.interrupted &&
          !cutDuringThinking(event.result.finalResult)
        ) {
          const {sessionId, id} = messageInfo;
          // The original transcript survives a failed retry, even if the
          // replacement question was already saved when generation failed.
          if (sessionId === from && event.result.finalResult.content?.trim()) {
            for (const old of retryRows) {
              await chatSessionStore.deleteMessageFromSession(sessionId, old);
            }
          }
          if (firstLocalTurn && activeSession?.id === sessionId) {
            finishFirstExchange(
              activeSession,
              event.result.finalResult.content,
            );
          }
          const counter = tokenCounterFor(localContext);
          const nCtx = localWindow();
          afterAnswer(engine, modelStore.tryAcquireGeneration, async idle => {
            // Speech that waited for the answer is written down now.
            await speechWrittenDown(idle);
            if (idle.signal.aborted) {
              return;
            }
            const session = chatSessionStore.sessions.find(
              s => s.id === sessionId,
            );
            if (!session || session.messages[0]?.id !== id) {
              return;
            }
            if (selectedModelId) {
              try {
                await generateTitle(
                  session,
                  selectedModelId,
                  idle,
                  counter,
                  nCtx,
                  cleanCompletionParams.stop,
                  (name, current) =>
                    chatSessionStore.updateSessionTitleBySessionId(
                      sessionId,
                      name,
                      current,
                    ),
                );
              } catch {
                // A failed title must not prevent the history checkpoint.
              }
            }
            if (idle.signal.aborted) {
              return;
            }
            const rows = session.messages.slice();
            const first = rows[rows.length - 1];
            const rollingSummary = await advanceSummary({
              rows,
              nCtx,
              counter,
              signal: idle.signal,
              summarize: createEngineSummarizer(idle.engine, {
                signal: idle.signal,
                stop: cleanCompletionParams.stop,
              }),
            });
            if (
              rollingSummary &&
              !idle.signal.aborted &&
              session.messages[0]?.id === id
            ) {
              await chatSessionStore.updateMessage(first.id, sessionId, {
                metadata: {rollingSummary},
              });
            }
          });
        }

        if (event.type === 'run_failed') {
          throw event.error;
        }
      }
      if (localChatOnly && stoppedByApp()) {
        await chatSessionStore.updateMessage(
          messageInfo.id,
          messageInfo.sessionId,
          {
            metadata: {interrupted: true},
          },
        );
        rememberInterruption();
      }
    } catch (error) {
      console.error('Completion error:', error);
      vtrace('run.error', {aborted: lease.signal.aborted});
      // Send stays blocked until an undone turn's rows are gone.
      if (!(error instanceof RemoteModelRequestWithdrawnError)) {
        runUi.stop();
      }

      // Stop any in-flight TTS — the completion errored, so buffered
      // audio should not keep playing.
      ttsStore.stop('run_error').catch(ttsErr => {
        console.warn('[useChatSession] TTS stop on error failed:', ttsErr);
      });

      const errorMessage = (error as Error).message;
      // Native tool-call parser throws on truncated JSON when the model
      // ran out of context mid-args (most often `render_html` with a
      // long string). Detect by error shape and route through the
      // turn's metadata so the footer can show a friendlier hint
      // instead of a multi-KB raw error dump.
      const isToolArgsParseError =
        LLAMARN_ERROR_PATTERNS.toolArgsParse.test(errorMessage);
      // Prompt-processing overflow: when the prompt itself exceeds n_ctx
      // (ctx_shift is off — the llama.rn default), the native layer throws
      // "Context is full" before any token is generated, so it never reaches
      // run_finished. Treat it as an n_ctx-exhaustion signal so the banner
      // surfaces instead of a raw error dump.
      const isContextFullError =
        LLAMARN_ERROR_PATTERNS.contextFull.test(errorMessage);
      const treatAsContextFull = isToolArgsParseError || isContextFullError;
      // Low-RAM devices can fail to allocate the speculative draft context at
      // first completion (the load-time memory check has no term for it).
      const isSpeculativeInitError =
        LLAMARN_ERROR_PATTERNS.speculativeInit.test(errorMessage);

      // Error rollback path. The empty/in-flight AssistantTurn row
      // already exists; preserve any partial steps and tag with
      // {interrupted, copyable} (plus {truncationLikely} on the
      // tool-call parse case). The store widening from step 2 ensures
      // this metadata write does not silently no-op on assistant_turn
      // rows and does not clobber metadata.steps.
      let turnAbsorbedError = false;
      const session = chatSessionStore.sessions.find(
        s => s.id === messageInfo.sessionId,
      );
      const currentMsg = session?.messages.find(
        msg => msg.id === messageInfo.id,
      );

      // A native failure can arrive before the throttled final chunk is
      // visible. Drain it before deciding whether there is anything to keep.
      if (
        localChatOnly &&
        currentMsg?.type === 'assistant_turn' &&
        currentMsg.steps?.[currentMsg.steps.length - 1]?.partial
      ) {
        await chatSessionStore.finalizeActiveStep(
          messageInfo.id,
          messageInfo.sessionId,
        );
      }

      const hasAnyStepContent =
        currentMsg?.type === 'assistant_turn' &&
        ((currentMsg as MessageType.AssistantTurn).steps ?? []).some(
          s => (s.content?.length ?? 0) > 0 || (s.toolCalls?.length ?? 0) > 0,
        );
      const hasLegacyText =
        currentMsg?.type === 'text' && !!(currentMsg as MessageType.Text).text;
      const hasThinking =
        localChatOnly &&
        currentMsg?.type === 'assistant_turn' &&
        (currentMsg.steps ?? []).some(step => !!step.reasoningContent);
      const hasPartialContent =
        hasAnyStepContent || hasLegacyText || hasThinking;

      const interrupted = localChatOnly && stoppedByApp();
      if (hasPartialContent || interrupted) {
        if (interrupted) {
          rememberInterruption();
        }
        // No finalResult on the abort path, so no turn reported a count.
        // truncationLikely is the n_ctx-exhaustion signal: when set, treat
        // the turn as full and pin `used` to the context window so the
        // sticky banner's freshness gate holds. Otherwise the count is
        // unknown, which is not zero.
        const isRemote = modelStore.activeModel?.origin === ModelOrigin.REMOTE;
        const effectiveNCtx = modelStore.activeModelCaps.effectiveContextLength;
        const abortSnapshot: CompletionResultSnapshot = {
          used: treatAsContextFull ? effectiveNCtx : undefined,
          contextFull: treatAsContextFull,
          isRemote,
        };
        await chatSessionStore.updateMessage(
          messageInfo.id,
          messageInfo.sessionId,
          {
            metadata: {
              interrupted: true,
              copyable: true,
              completionResult: abortSnapshot,
              ...(isToolArgsParseError ? {truncationLikely: true} : {}),
            },
          },
        );
        chatSessionStore.recordCompletionSnapshot(abortSnapshot);
        // The turn now carries the failure context; suppress the
        // duplicate `Completion failed: …` system message dump.
        turnAbsorbedError = true;
      } else {
        // A prompt that overflows n_ctx throws before any token, so there
        // is no content to keep — but still record the snapshot so the
        // banner surfaces the full state. The empty turn is cleaned up
        // below; the store snapshot drives the banner independently.
        // Per-process for this draft: with no message persisted, the banner
        // does not rehydrate after a session switch / restart (it re-fires
        // on the next overflowing send).
        if (isContextFullError) {
          const isRemote =
            modelStore.activeModel?.origin === ModelOrigin.REMOTE;
          const effectiveNCtx =
            modelStore.activeModelCaps.effectiveContextLength;
          chatSessionStore.recordCompletionSnapshot({
            used: effectiveNCtx,
            contextFull: true,
            isRemote,
          });
          turnAbsorbedError = true;
        }
        await chatSessionStore.deleteMessageFromSession(
          messageInfo.sessionId,
          messageInfo.id,
        );
      }

      // The user can have another chat open by now.
      const addNotice = (text: string) =>
        chatSessionStore.addMessageToSession(
          messageInfo.sessionId,
          systemRow(text),
        );

      if (turnAbsorbedError) {
        // Footer already surfaces interrupted / truncationLikely; nothing
        // more to add to chat.
      } else if (error instanceof RemoteModelRequestWithdrawnError) {
        if (!hasPartialContent) {
          await chatSessionStore.deleteMessageFromSession(
            messageInfo.sessionId,
            textMessage.id,
          );
          if (wasUntitled) {
            await chatSessionStore.updateSessionTitleBySessionId(
              messageInfo.sessionId,
              NEW_SESSION_TITLE,
            );
          }
          undone = {message, sessionId: messageInfo.sessionId};
        }
      } else if (error instanceof RemoteModelNotReadyError) {
        const text = routerFailureMessage(
          error.cause,
          error.serverMessage,
          l10n,
        );
        await addNotice(text);
        AccessibilityInfo.announceForAccessibility(text);
      } else if (errorMessage.includes('network')) {
        await addNotice(l10n.common.networkError);
      } else if (isToolArgsParseError) {
        // No turn content to attach the hint to — fall back to a
        // friendly system message instead of the raw native error dump.
        await addNotice(l10n.chat.toolCallTruncated);
      } else if (isSpeculativeInitError) {
        await addNotice(l10n.chat.speculativeInitFailed);
      } else if (isContextFullError) {
        // No turn to attach to; surface the banner via a store snapshot
        // rather than dumping the raw "Context is full" native error.
        chatSessionStore.recordCompletionSnapshot({
          used: modelStore.activeModelCaps.effectiveContextLength,
          contextFull: true,
          isRemote: modelStore.activeModel?.origin === ModelOrigin.REMOTE,
        });
      } else {
        await addNotice(`${l10n.chat.completionFailed}${errorMessage}`);
      }
    }
    return undone;
  };

  const handleResetConversation = async () => {
    conversationIdRef.current = randId();
    await addSystemMessage(l10n.chat.conversationReset);
  };

  const handleStopPress = async () => {
    vtrace('stopPress', {
      lease: !!leaseRef.current,
      stopsBeforeLease: stopsBeforeLease.current,
    });
    if (leaseRef.current) {
      if (lastQuestion.current) {
        lastQuestion.current.stopped = true;
      }
      stoppedLeaseRef.current = leaseRef.current;
      leaseRef.current.abort();
    } else {
      stopsBeforeLease.current += 1;
    }
    // Stop any in-flight TTS so buffered audio doesn't keep playing
    // after the user tapped Stop.
    ttsStore.stop('stop_press').catch(err => {
      console.warn('[useChatSession] TTS stop on user-stop failed:', err);
    });
  };

  return {
    handleSendPress,
    handleResetConversation,
    handleStopPress,
  };
};
