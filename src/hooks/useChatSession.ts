import React, {useRef} from 'react';
import {AccessibilityInfo} from 'react-native';
import {toJS} from 'mobx';
import type {JinjaFormattedChatResult} from 'llama.rn';
import {advanceSummary} from '../services/context/localHistory';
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
import {randId} from '../utils';
import {L10nContext} from '../utils';
import {
  chatSessionStore,
  modelStore,
  NEW_SESSION_TITLE,
  palStore,
  serverStore,
  ttsStore,
} from '../store';
import type {GenerationLease} from '../store/generationLease';
import {resolveReasoningCapability} from '../utils/reasoningCapability';
import {MessageType, ModelOrigin, User} from '../utils/types';
import {RemoteModelRequestWithdrawnError} from '../utils/errors';
import {resolveSystemMessages} from '../utils/systemPromptResolver';
import {acquireKeepAwake} from '../utils/keepAwake';
import {vtrace} from '../utils/voiceTrace';
import {ApiCompletionParams} from '../utils/completionTypes';
import {talentRegistry} from '../services/talents';
import type {ToolDefinition} from '../services/talents/types';
import {
  createEngineSummarizer,
  createTokenCounter,
  LOCAL_HISTORY_SHARE,
  type CompactionMemory,
  type TokenCounter,
} from '../services/context';
import {
  agentStateReducer,
  createTriggerMarkerCache,
  initialAgentUiState,
  runAgent,
  type AgentUiState,
} from '../services/agent';

import {
  type UndoneSend,
  type SendOptions,
  savedRetryRows,
  localWindow,
  prepareCompletion,
} from './chatSession/send';
import {
  type TtsRunState,
  applyEventToStore,
  yieldToTouches,
} from './chatSession/stream';
import {
  cutDuringThinking,
  unlessAborted,
  settleFailedRun,
} from './chatSession/stop';

export type {PreparedPrompt, SendOptions, UndoneSend} from './chatSession/send';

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

    const activeSession = chatSessionStore.sessions.find(
      s => s.id === chatSessionStore.activeSessionId,
    );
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
    let turn:
      {sessionId: string; metadata: Record<string, unknown>} | undefined;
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
      turn = {sessionId, metadata: prepared.metadata};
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
      turn,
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

      undone = await settleFailedRun({
        error,
        message,
        questionId: textMessage.id,
        messageInfo,
        localChatOnly,
        stoppedByApp,
        rememberInterruption,
        wasUntitled,
        systemRow,
        l10n,
      });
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
