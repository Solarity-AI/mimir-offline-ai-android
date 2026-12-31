// Stopping: a run that ends before its answer is complete, because the user or
// the app stopped it or because it failed.

import {AccessibilityInfo} from 'react-native';
import {
  chatSessionStore,
  modelStore,
  NEW_SESSION_TITLE,
  ttsStore,
} from '../../store';
import {MessageType, ModelOrigin} from '../../utils/types';
import {
  RemoteModelNotReadyError,
  RemoteModelRequestWithdrawnError,
} from '../../utils/errors';
import {routerFailureMessage} from '../../utils/routerCopy';
import {LLAMARN_ERROR_PATTERNS} from '../../utils/llamaRnErrors';
import {
  CompletionResult,
  CompletionResultSnapshot,
} from '../../utils/completionTypes';

import type {UndoneSend} from './send';

// A limit on visible answer tokens is intentional. Hitting the native
// backstop before leaving the thinking channel is a different outcome.
export const cutDuringThinking = (result: CompletionResult) =>
  !!result.reasoning_content?.trim() &&
  !result.content?.trim() &&
  (result.stopped_limit === 1 || result.context_full || result.truncated);

/** Resolves to undefined as soon as the signal aborts. */
export const unlessAborted = <T>(work: Promise<T>, signal: AbortSignal) =>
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

/**
 * Ends a run that threw. Keeps a partial answer and marks it as interrupted,
 * or removes the empty one and says why. Returns the question when the send
 * was taken back.
 */
export async function settleFailedRun({
  error,
  message,
  questionId,
  messageInfo,
  localChatOnly,
  stoppedByApp,
  rememberInterruption,
  wasUntitled,
  systemRow,
  l10n,
}: {
  error: unknown;
  message: MessageType.PartialText;
  questionId: string;
  messageInfo: {id: string; sessionId: string};
  localChatOnly: boolean;
  /** Read late: the app can stop the run while its last text is saved. */
  stoppedByApp: () => boolean;
  rememberInterruption: () => void;
  wasUntitled: boolean;
  systemRow: (text: string) => MessageType.Text;
  l10n: any;
}): Promise<UndoneSend | undefined> {
  let undone: UndoneSend | undefined;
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
  const currentMsg = session?.messages.find(msg => msg.id === messageInfo.id);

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
  const hasPartialContent = hasAnyStepContent || hasLegacyText || hasThinking;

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
      const isRemote = modelStore.activeModel?.origin === ModelOrigin.REMOTE;
      const effectiveNCtx = modelStore.activeModelCaps.effectiveContextLength;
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
        questionId,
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
    const text = routerFailureMessage(error.cause, error.serverMessage, l10n);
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
  return undone;
}
