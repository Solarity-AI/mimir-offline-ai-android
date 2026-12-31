jest.unmock('../ChatSessionStore');

import {AppState} from 'react-native';

import {chatSessionStore, defaultCompletionSettings} from '../ChatSessionStore';
import {chatSessionRepository} from '../../repositories/ChatSessionRepository';
import {AgentStep, AgentToolOutcome, MessageType} from '../../utils/types';
import {initialAgentUiState} from '../../services/agent';

jest.spyOn(chatSessionRepository, 'updateMessage');
jest.spyOn(chatSessionRepository, 'updateSessionTitle');

const author = {id: 'assistant'};

function makeAssistantTurn(
  steps: AgentStep[] = [],
  overrides: Partial<MessageType.AssistantTurn> = {},
): MessageType.AssistantTurn {
  return {
    id: 'turn-1',
    type: 'assistant_turn',
    author,
    createdAt: 1700000000000,
    steps,
    metadata: {copyable: true},
    ...overrides,
  };
}

describe('ChatSessionStore — AssistantTurn extensions', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    chatSessionStore.sessions = [];
    chatSessionStore.activeSessionId = null;
    chatSessionStore.agentUiState = {...initialAgentUiState};
    (chatSessionRepository.updateMessage as jest.Mock).mockResolvedValue(true);
    (chatSessionRepository.updateSessionTitle as jest.Mock).mockResolvedValue(
      undefined,
    );
  });

  // ---------- agentUiState + isGeneratingToolCall computed ----------

  describe('agentUiState + isGeneratingToolCall (@computed)', () => {
    it('isGeneratingToolCall is computed from agentUiState.status', () => {
      chatSessionStore.setAgentUiState({
        status: 'generating_tool_call',
        pendingTalentNames: ['calculate'],
        hitMaxTurns: false,
      });
      expect(chatSessionStore.isGeneratingToolCall).toBe(true);

      chatSessionStore.setAgentUiState({
        status: 'streaming_text',
        pendingTalentNames: [],
        hitMaxTurns: false,
      });
      expect(chatSessionStore.isGeneratingToolCall).toBe(false);
    });

    it('setAgentUiState replaces the whole state object', () => {
      const next = {
        status: 'executing_tool' as const,
        pendingTalentNames: ['render_html'],
        hitMaxTurns: false,
      };
      chatSessionStore.setAgentUiState(next);
      expect(chatSessionStore.agentUiState).toEqual(next);
    });
  });

  // ---------- pushAgentStep / appendToolOutcome / finalizeActiveStep ----------

  describe('pushAgentStep', () => {
    it('appends a new step to an assistant_turn message and persists steps wholesale', async () => {
      const turn = makeAssistantTurn([{content: 'first'}]);
      chatSessionStore.sessions = [
        {
          id: 'session1',
          title: 'Session',
          date: new Date().toISOString(),
          messages: [turn],
          completionSettings: defaultCompletionSettings,
          settingsSource: 'pal',
        },
      ];
      chatSessionStore.activeSessionId = 'session1';

      const newStep: AgentStep = {partial: true};
      await chatSessionStore.pushAgentStep(turn.id, 'session1', newStep);

      const updated = chatSessionStore.sessions[0]
        .messages[0] as MessageType.AssistantTurn;
      expect(updated.steps).toHaveLength(2);
      expect(updated.steps[1]).toEqual(newStep);

      expect(chatSessionRepository.updateMessage).toHaveBeenCalledWith(
        turn.id,
        {steps: updated.steps},
      );
    });

    it('is a no-op when the message is not an assistant_turn', async () => {
      const textMsg: MessageType.Text = {
        id: 'm1',
        type: 'text',
        text: 'hi',
        author,
        createdAt: 1,
      };
      chatSessionStore.sessions = [
        {
          id: 'session1',
          title: 'Session',
          date: '',
          messages: [textMsg],
          completionSettings: defaultCompletionSettings,
          settingsSource: 'pal',
        },
      ];
      chatSessionStore.activeSessionId = 'session1';

      await chatSessionStore.pushAgentStep('m1', 'session1', {partial: true});
      expect(chatSessionRepository.updateMessage).not.toHaveBeenCalled();
    });

    it('flushes any pending streaming update onto the OLD lastIdx before adding the new step (regression: stale throttle leaked step-0 content into step-1)', async () => {
      // Simulates: final token for step 0 schedules a throttled write,
      // step_finished + tool events run synchronously, step_started(1)
      // pushes a new step. Without the flush, the timer fires later
      // and applies step 0's pending content to step 1 (which is now
      // lastIdx) — producing the duplicate-text-after-preview regression.
      jest.useFakeTimers();
      const dateNowSpy = jest.spyOn(Date, 'now').mockReturnValue(2_000_000);
      try {
        (chatSessionStore as any).lastStreamingUpdateTime = 2_000_000;
        (chatSessionStore as any).pendingStreamingUpdate = null;
        if ((chatSessionStore as any).streamingThrottleTimer) {
          clearTimeout((chatSessionStore as any).streamingThrottleTimer);
          (chatSessionStore as any).streamingThrottleTimer = null;
        }

        const turn = makeAssistantTurn([
          {content: "I'll generate the page", partial: true},
        ]);
        chatSessionStore.sessions = [
          {
            id: 'session1',
            title: '',
            date: '',
            messages: [turn],
            completionSettings: defaultCompletionSettings,
            settingsSource: 'pal',
          },
        ];
        chatSessionStore.activeSessionId = 'session1';

        // Schedule a pending streaming update for step 0.
        chatSessionStore.updateActiveStepStreaming(turn.id, 'session1', {
          content: "I'll generate the page",
        });
        expect((chatSessionStore as any).pendingStreamingUpdate).not.toBeNull();
        expect((chatSessionStore as any).streamingThrottleTimer).not.toBeNull();

        // Now push step 1 BEFORE the throttle fires. The flush must
        // drain the pending write onto step 0 first.
        await chatSessionStore.pushAgentStep(turn.id, 'session1', {
          partial: true,
        });

        const updated = chatSessionStore.sessions[0]
          .messages[0] as MessageType.AssistantTurn;
        expect(updated.steps).toHaveLength(2);
        // Step 0 keeps its content (flushed onto the right step).
        expect(updated.steps[0].content).toBe("I'll generate the page");
        // Step 1 is empty (NOT polluted with step 0's content).
        expect(updated.steps[1].content).toBeUndefined();
        // Pending slot drained.
        expect((chatSessionStore as any).pendingStreamingUpdate).toBeNull();
        expect((chatSessionStore as any).streamingThrottleTimer).toBeNull();
      } finally {
        dateNowSpy.mockRestore();
        jest.useRealTimers();
      }
    });
  });

  describe('appendToolOutcome', () => {
    it('#6 appends outcome onto the active (last) step of an assistant_turn', async () => {
      const initialStep: AgentStep = {
        content: 'thinking',
        toolCalls: [{id: 'c0', function: {name: 'calculate', arguments: '{}'}}],
      };
      const turn = makeAssistantTurn([{content: 'preamble'}, initialStep]);
      chatSessionStore.sessions = [
        {
          id: 'session1',
          title: 'Session',
          date: '',
          messages: [turn],
          completionSettings: defaultCompletionSettings,
          settingsSource: 'pal',
        },
      ];
      chatSessionStore.activeSessionId = 'session1';

      const outcome: AgentToolOutcome = {
        callId: 'c0',
        toolName: 'calculate',
        result: {type: 'text', summary: '42'},
        responseContent: '42',
      };
      await chatSessionStore.appendToolOutcome(turn.id, 'session1', outcome);

      const updated = chatSessionStore.sessions[0]
        .messages[0] as MessageType.AssistantTurn;
      // Earlier step untouched.
      expect(updated.steps[0]).toEqual({content: 'preamble'});
      // Last step gets the outcome appended.
      expect(updated.steps[1].toolOutcomes).toEqual([outcome]);
      expect(chatSessionRepository.updateMessage).toHaveBeenCalledWith(
        turn.id,
        {steps: updated.steps},
      );
    });

    it('returns silently when there are no steps yet', async () => {
      const turn = makeAssistantTurn([]);
      chatSessionStore.sessions = [
        {
          id: 'session1',
          title: '',
          date: '',
          messages: [turn],
          completionSettings: defaultCompletionSettings,
          settingsSource: 'pal',
        },
      ];
      chatSessionStore.activeSessionId = 'session1';

      await chatSessionStore.appendToolOutcome(turn.id, 'session1', {
        callId: 'c0',
        toolName: 'calculate',
        result: {type: 'text', summary: '0'},
        responseContent: '0',
      });
      expect(chatSessionRepository.updateMessage).not.toHaveBeenCalled();
    });
  });

  describe('appendToolCall', () => {
    it('writes step.toolCalls with ids that match outcomes appended afterwards', async () => {
      const turn = makeAssistantTurn([
        {content: 'preamble'},
        {content: 'thinking', partial: true},
      ]);
      chatSessionStore.sessions = [
        {
          id: 'session1',
          title: 'Session',
          date: '',
          messages: [turn],
          completionSettings: defaultCompletionSettings,
          settingsSource: 'pal',
        },
      ];
      chatSessionStore.activeSessionId = 'session1';

      // Runner-normalized calls (synthetic ids reconciled).
      const calls = [
        {
          id: 'call_seed_0',
          type: 'function' as const,
          function: {name: 'calculate', arguments: '{}'},
        },
      ];
      await chatSessionStore.appendToolCall(turn.id, 'session1', calls);

      // Outcome arrives with the same id (runner uses the same
      // normalized id for both events).
      const outcome: AgentToolOutcome = {
        callId: 'call_seed_0',
        toolName: 'calculate',
        result: {type: 'text', summary: '42'},
        responseContent: '42',
      };
      await chatSessionStore.appendToolOutcome(turn.id, 'session1', outcome);

      const updated = chatSessionStore.sessions[0]
        .messages[0] as MessageType.AssistantTurn;
      // Earlier step untouched.
      expect(updated.steps[0]).toEqual({content: 'preamble'});
      // Last step has both toolCalls and the outcome with matching id.
      const lastStep = updated.steps[1];
      expect(lastStep.toolCalls).toEqual(calls);
      expect(lastStep.toolOutcomes).toEqual([outcome]);
      // Single-writer invariant: ids match by construction.
      expect(lastStep.toolCalls?.[0].id).toBe(
        lastStep.toolOutcomes?.[0].callId,
      );
    });

    it('replaces (does not merge) the active step toolCalls', async () => {
      // Even if a stale toolCalls array somehow exists on the active
      // step, appendToolCall replaces it wholesale with the runner's
      // authoritative list.
      const stale = [
        {
          id: 'stale',
          type: 'function' as const,
          function: {name: 'old', arguments: '{}'},
        },
      ];
      const turn = makeAssistantTurn([
        {content: 'thinking', partial: true, toolCalls: stale},
      ]);
      chatSessionStore.sessions = [
        {
          id: 'session1',
          title: '',
          date: '',
          messages: [turn],
          completionSettings: defaultCompletionSettings,
          settingsSource: 'pal',
        },
      ];
      chatSessionStore.activeSessionId = 'session1';

      const fresh = [
        {
          id: 'call_fresh_0',
          type: 'function' as const,
          function: {name: 'calculate', arguments: '{}'},
        },
      ];
      await chatSessionStore.appendToolCall(turn.id, 'session1', fresh);

      const updated = chatSessionStore.sessions[0]
        .messages[0] as MessageType.AssistantTurn;
      expect(updated.steps[0].toolCalls).toEqual(fresh);
    });

    it('returns silently when there are no steps yet', async () => {
      const turn = makeAssistantTurn([]);
      chatSessionStore.sessions = [
        {
          id: 'session1',
          title: '',
          date: '',
          messages: [turn],
          completionSettings: defaultCompletionSettings,
          settingsSource: 'pal',
        },
      ];
      chatSessionStore.activeSessionId = 'session1';

      await chatSessionStore.appendToolCall(turn.id, 'session1', [
        {
          id: 'c0',
          type: 'function',
          function: {name: 'calculate', arguments: '{}'},
        },
      ]);
      expect(chatSessionRepository.updateMessage).not.toHaveBeenCalled();
    });
  });

  describe('finalizeActiveStep', () => {
    it('marks the last step as partial=false and persists wholesale', async () => {
      const turn = makeAssistantTurn([
        {content: 'preamble'},
        {content: 'final', partial: true},
      ]);
      chatSessionStore.sessions = [
        {
          id: 'session1',
          title: '',
          date: '',
          messages: [turn],
          completionSettings: defaultCompletionSettings,
          settingsSource: 'pal',
        },
      ];
      chatSessionStore.activeSessionId = 'session1';

      await chatSessionStore.finalizeActiveStep(turn.id, 'session1');

      const updated = chatSessionStore.sessions[0]
        .messages[0] as MessageType.AssistantTurn;
      expect(updated.steps[0]).toEqual({content: 'preamble'});
      expect(updated.steps[1].partial).toBe(false);
      expect(chatSessionRepository.updateMessage).toHaveBeenCalledWith(
        turn.id,
        {steps: updated.steps},
      );
    });
  });

  // ---------- updateActiveStepStreaming + throttle-share ----------

  describe('updateActiveStepStreaming', () => {
    let mockTime: number;
    let dateNowSpy: jest.SpyInstance;

    beforeEach(() => {
      mockTime = 2000000;
      dateNowSpy = jest.spyOn(Date, 'now').mockImplementation(() => mockTime);
      jest.useFakeTimers();
      (chatSessionStore as any).lastStreamingUpdateTime = 0;
      (chatSessionStore as any).pendingStreamingUpdate = null;
      if ((chatSessionStore as any).streamingThrottleTimer) {
        clearTimeout((chatSessionStore as any).streamingThrottleTimer);
        (chatSessionStore as any).streamingThrottleTimer = null;
      }
    });

    afterEach(() => {
      jest.useRealTimers();
      dateNowSpy.mockRestore();
    });

    it('#5 merges into steps[steps.length - 1] only; earlier steps untouched', () => {
      const turn = makeAssistantTurn([
        {content: 'first', partial: false},
        {content: '', partial: true},
      ]);
      chatSessionStore.sessions = [
        {
          id: 'session1',
          title: '',
          date: '',
          messages: [turn],
          completionSettings: defaultCompletionSettings,
          settingsSource: 'pal',
        },
      ];
      chatSessionStore.activeSessionId = 'session1';

      chatSessionStore.updateActiveStepStreaming(turn.id, 'session1', {
        content: 'streaming text',
      });
      jest.advanceTimersByTime(0);
      const updated = chatSessionStore.sessions[0]
        .messages[0] as MessageType.AssistantTurn;
      // Earlier step untouched.
      expect(updated.steps[0]).toEqual({content: 'first', partial: false});
      // Active step has streaming content.
      expect(updated.steps[1].content).toBe('streaming text');
      expect(updated.steps[1].partial).toBe(true);
    });

    it('#7 reuses the same throttle slot as updateMessageStreaming (per-token writes coalesce, not stack)', () => {
      const turn = makeAssistantTurn([{content: '', partial: true}]);
      chatSessionStore.sessions = [
        {
          id: 'session1',
          title: '',
          date: '',
          messages: [turn],
          completionSettings: defaultCompletionSettings,
          settingsSource: 'pal',
        },
      ];
      chatSessionStore.activeSessionId = 'session1';

      // First call: applies on the next timer tick (no throttle active).
      chatSessionStore.updateActiveStepStreaming(turn.id, 'session1', {
        content: 'a',
      });
      jest.advanceTimersByTime(0);
      expect(
        (chatSessionStore.sessions[0].messages[0] as MessageType.AssistantTurn)
          .steps[0].content,
      ).toBe('a');

      // Subsequent calls within the throttle window: coalesce into the
      // single slot. The pendingStreamingUpdate is overwritten — never
      // appended to a queue.
      chatSessionStore.updateActiveStepStreaming(turn.id, 'session1', {
        content: 'a-b',
      });
      chatSessionStore.updateActiveStepStreaming(turn.id, 'session1', {
        content: 'a-b-c',
      });
      expect((chatSessionStore as any).pendingStreamingUpdate).toEqual({
        kind: 'step',
        id: turn.id,
        sessionId: 'session1',
        partial: {content: 'a-b-c'},
      });

      // Mixing in a legacy text update overwrites the same slot — confirms
      // the throttle slot is shared across paths, not per-shape.
      chatSessionStore.updateMessageStreaming(turn.id, 'session1', {
        text: 'legacy',
      });
      expect((chatSessionStore as any).pendingStreamingUpdate.kind).toBe(
        'text',
      );
    });

    describe('while the app is in the background', () => {
      // Android pauses JS timers there, so no test here advances them.
      const realState = AppState.currentState;
      const setAppState = (state: typeof realState) => {
        (AppState as any).currentState = state;
      };
      // Moves the clock without firing a timer.
      const pass = (ms: number) => jest.setSystemTime(Date.now() + ms);
      const stream = (content: string) =>
        chatSessionStore.updateActiveStepStreaming('turn-1', 'session1', {
          content,
        });
      const savedAnswers = () =>
        (chatSessionRepository.updateMessage as jest.Mock).mock.calls.map(
          ([, update]) => update.steps[0].content,
        );

      beforeEach(() => {
        chatSessionStore.sessions = [
          {
            id: 'session1',
            title: '',
            date: '',
            messages: [makeAssistantTurn([{content: '', partial: true}])],
            completionSettings: defaultCompletionSettings,
            settingsSource: 'pal',
          },
        ];
        chatSessionStore.activeSessionId = 'session1';
        (chatSessionRepository.updateMessage as jest.Mock).mockClear();
      });

      afterEach(() => {
        setAppState(realState);
      });

      it('saves the answer although no timer fires', () => {
        setAppState('background');
        stream('one');
        expect(savedAnswers()).toEqual(['one']);
      });

      it('saves again after a second, not for each token', () => {
        setAppState('background');
        stream('one');
        pass(999);
        stream('one two');
        expect(chatSessionRepository.updateMessage).toHaveBeenCalledTimes(1);
        pass(1);
        stream('one two three');
        expect(chatSessionRepository.updateMessage).toHaveBeenCalledTimes(2);
        expect(savedAnswers()[1]).toBe('one two three');
      });

      it('saves although a timer was armed before the user left', () => {
        stream('one');
        expect(chatSessionRepository.updateMessage).not.toHaveBeenCalled();
        setAppState('background');
        stream('one two');
        expect(savedAnswers()).toEqual(['one two']);
      });

      it('shows the newest text with the first token after the return', () => {
        setAppState('background');
        stream('one');
        pass(10);
        stream('one two');
        setAppState('active');
        stream('one two three');
        jest.advanceTimersByTime(30);
        expect(savedAnswers().pop()).toBe('one two three');
      });

      it('keeps the last tokens when the step ends in the background', async () => {
        setAppState('background');
        stream('one');
        pass(10);
        stream('one two');
        await chatSessionStore.finalizeActiveStep('turn-1', 'session1');
        expect(savedAnswers().pop()).toBe('one two');
      });
    });
  });

  // ---------- saving a growing answer ----------

  describe('saving a growing answer while the app is open', () => {
    const update = chatSessionRepository.updateMessage as jest.Mock;
    const realState = AppState.currentState;
    // Registered once, when the store was created.
    const appStateListeners = (
      AppState.addEventListener as jest.Mock
    ).mock.calls.map(([, listener]) => listener);
    const stream = (content: string) =>
      chatSessionStore.updateActiveStepStreaming('turn-1', 'session1', {
        content,
      });
    /** One token every 50 ms. */
    const streamTokens = (from: number, to: number) => {
      for (let i = from; i <= to; i++) {
        stream(`token ${i}`);
        jest.advanceTimersByTime(50);
      }
    };
    const shown = () =>
      (chatSessionStore.sessions[0].messages[0] as MessageType.AssistantTurn)
        .steps[0].content;
    // Copied at each save: the store changes the same steps array later.
    let saved: (string | undefined)[] = [];

    beforeEach(async () => {
      jest.useFakeTimers();
      chatSessionStore.sessions = [
        {
          id: 'session1',
          title: '',
          date: '',
          messages: [makeAssistantTurn([{content: '', partial: true}])],
          completionSettings: defaultCompletionSettings,
          settingsSource: 'pal',
        },
      ];
      chatSessionStore.activeSessionId = 'session1';
      // Ends whatever an earlier test left waiting.
      await chatSessionStore.finalizeActiveStep('turn-1', 'session1');
      (chatSessionStore as any).lastStreamingUpdateTime = 0;
      update.mockClear();
      saved = [];
      update.mockImplementation(async (_id, {steps}) => {
        saved.push(steps[0].content);
        return true;
      });
    });

    afterEach(() => {
      (AppState as any).currentState = realState;
      jest.useRealTimers();
    });

    it('saves once a second, while the screen follows each token', () => {
      stream('token 0');
      jest.advanceTimersByTime(50);
      expect(saved).toEqual(['token 0']);

      for (let i = 1; i <= 60; i++) {
        streamTokens(i, i);
        expect(shown()).toBe(`token ${i}`);
      }
      // 3 seconds and 60 tokens later.
      expect(update.mock.calls.length).toBeLessThanOrEqual(4);
    });

    it('saves the newest text when the tokens pause', () => {
      streamTokens(1, 5);
      expect(saved).toEqual(['token 1']);
      jest.advanceTimersByTime(1000);
      expect(saved).toEqual(['token 1', 'token 5']);
      jest.advanceTimersByTime(5000);
      expect(update).toHaveBeenCalledTimes(2);
    });

    it('saves the newest text at once when the user leaves the app', () => {
      streamTokens(1, 5);
      stream('token 6');
      (AppState as any).currentState = 'background';
      appStateListeners.forEach(listener => listener('background'));
      expect(saved).toEqual(['token 1', 'token 6']);
    });

    it('saves the whole answer when the step ends, and nothing older after it', async () => {
      streamTokens(1, 5);
      stream('token 6');
      await chatSessionStore.finalizeActiveStep('turn-1', 'session1');
      const last = update.mock.calls[update.mock.calls.length - 1][1];
      expect(last.steps[0]).toEqual({content: 'token 6', partial: false});
      update.mockClear();
      jest.advanceTimersByTime(5000);
      expect(update).not.toHaveBeenCalled();
    });

    it('does not save an answer that was deleted in the meantime', () => {
      streamTokens(1, 5);
      update.mockClear();
      chatSessionStore.sessions[0].messages = [];
      jest.advanceTimersByTime(5000);
      expect(update).not.toHaveBeenCalled();
    });
  });

  // ---------- updateMessage on assistant_turn ----------

  describe('updateMessage on assistant_turn (#8)', () => {
    it('writes {metadata: {interrupted: true}} without losing steps (regression guard for error rollback)', async () => {
      const steps: AgentStep[] = [
        {content: 'preamble', partial: false},
        {
          content: 'partial answer',
          partial: false,
          toolCalls: [
            {id: 'c0', function: {name: 'calculate', arguments: '{}'}},
          ],
        },
      ];
      const turn = makeAssistantTurn(steps, {
        metadata: {copyable: true, contextId: 'ctx-1'},
      });
      chatSessionStore.sessions = [
        {
          id: 'session1',
          title: '',
          date: '',
          messages: [turn],
          completionSettings: defaultCompletionSettings,
          settingsSource: 'pal',
        },
      ];
      chatSessionStore.activeSessionId = 'session1';

      await chatSessionStore.updateMessage(turn.id, 'session1', {
        metadata: {interrupted: true, copyable: true},
      });

      const updated = chatSessionStore.sessions[0]
        .messages[0] as MessageType.AssistantTurn;
      // Type unchanged.
      expect(updated.type).toBe('assistant_turn');
      // Steps preserved (unaffected by the metadata-only update).
      expect(updated.steps).toEqual(steps);
      // metadata merged with existing fields.
      expect(updated.metadata?.contextId).toBe('ctx-1');
      expect(updated.metadata?.copyable).toBe(true);
      expect(updated.metadata?.interrupted).toBe(true);
      // Repository called with the metadata-only update.
      expect(chatSessionRepository.updateMessage).toHaveBeenCalledWith(
        turn.id,
        {metadata: {interrupted: true, copyable: true}},
      );
    });

    it('updates assistant_turn steps top-level via updateMessage', async () => {
      const turn = makeAssistantTurn([{content: 'old'}]);
      chatSessionStore.sessions = [
        {
          id: 'session1',
          title: '',
          date: '',
          messages: [turn],
          completionSettings: defaultCompletionSettings,
          settingsSource: 'pal',
        },
      ];
      chatSessionStore.activeSessionId = 'session1';

      const newSteps: AgentStep[] = [{content: 'new', partial: false}];
      await chatSessionStore.updateMessage(turn.id, 'session1', {
        steps: newSteps,
      });

      const updated = chatSessionStore.sessions[0]
        .messages[0] as MessageType.AssistantTurn;
      expect(updated.steps).toEqual(newSteps);
    });
  });

  // ---------- updateSessionTitle on a session ending in assistant_turn (#9) ----------

  describe('updateSessionTitle on assistant_turn-ending sessions (#9)', () => {
    it('derives title from derivedText(message), not empty, when last message is assistant_turn', async () => {
      const turn = makeAssistantTurn([{content: 'Hello there, friend'}]);
      const session = {
        id: 'session1',
        title: 'New Session',
        date: new Date().toISOString(),
        messages: [turn],
        completionSettings: defaultCompletionSettings,
        settingsSource: 'pal' as const,
      };

      await chatSessionStore.updateSessionTitle(session);
      expect(chatSessionRepository.updateSessionTitle).toHaveBeenCalledWith(
        session.id,
        'Hello there, friend',
      );
      expect(session.title).toBe('Hello there, friend');
    });

    it('multi-step turn: title joins step.content with blank line, then truncates if needed', async () => {
      const turn = makeAssistantTurn([
        {content: 'Let me look that up'},
        {content: 'The answer is 42'},
      ]);
      const session = {
        id: 'session1',
        title: 'New Session',
        date: '',
        messages: [turn],
        completionSettings: defaultCompletionSettings,
        settingsSource: 'pal' as const,
      };
      await chatSessionStore.updateSessionTitle(session);
      // 'Let me look that up\n\nThe answer is 42' is 39 chars — under 40, so
      // no truncation.
      expect(session.title).toBe('Let me look that up\n\nThe answer is 42');
    });

    it('skips when steps yield no derived text', async () => {
      const turn = makeAssistantTurn([
        {
          toolCalls: [
            {id: 'c0', function: {name: 'calculate', arguments: '{}'}},
          ],
        },
      ]);
      const session = {
        id: 'session1',
        title: 'New Session',
        date: '',
        messages: [turn],
        completionSettings: defaultCompletionSettings,
        settingsSource: 'pal' as const,
      };
      await chatSessionStore.updateSessionTitle(session);
      expect(chatSessionRepository.updateSessionTitle).not.toHaveBeenCalled();
      expect(session.title).toBe('New Session');
    });
  });
});
