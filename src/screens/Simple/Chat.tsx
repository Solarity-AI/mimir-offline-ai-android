import React, {useContext, useEffect, useRef, useState} from 'react';
import {
  Alert,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import {observer} from 'mobx-react';
import {useNavigation, type ParamListBase} from '@react-navigation/native';
import type {DrawerNavigationProp} from '@react-navigation/drawer';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {KeyboardAvoidingView} from 'react-native-keyboard-controller';
import Icon from 'react-native-vector-icons/MaterialCommunityIcons';

import {MicButton} from '../../components/MicButton';
import {VoiceRecordingBar} from '../../components/VoiceRecordingBar';
import {useChatSession, type SendOptions} from '../../hooks/useChatSession';
import {useVoiceCapture} from '../../hooks/useVoiceCapture';
import {DocumentQuestionError} from '../../services/rag/cite';
import {
  asrStore,
  chatSessionStore,
  documentStore,
  modelStore,
  NEW_CHAT_DRAFT_KEY,
} from '../../store';
import {t} from '../../locales';
import {L10nContext} from '../../utils';
import {user, assistant} from '../../utils/chat';
import {ROUTES} from '../../utils/navigationConstants';
import {MessageType, ModelOrigin, type Model} from '../../utils/types';
import {openMicSettings} from '../../utils/asrMicPermission';

import {AnswerWith} from './AnswerWith';
import {ChatInstructions} from './ChatInstructions';
import {ChatThinking} from './ChatThinking';
import {MimirMark, IconAction, ReadFailure} from './Controls';
import {ContextBar} from './ContextBar';
import {Conversation} from './Conversation';
import {StartModel} from './Models';
import {documentErrorText} from './documentList';
import {activate, isUncensoredModel, labelFor} from './library';
import {applyPreset, promptPresets} from './promptPresets';
import {useSimpleColors} from './theme';

const generalExamples = [
  {icon: 'weather-night', text: 'Explain how tides work'},
  {icon: 'map-outline', text: 'Help me plan a day trip'},
  {icon: 'pencil-outline', text: 'Write a 3-line poem'},
];

const candidExamples = [
  [
    {icon: 'chat-question-outline', text: 'When is mercy cruel?'},
    {icon: 'scale-balance', text: 'Defend wartime censorship'},
    {icon: 'pencil-outline', text: 'Write a villain’s confession'},
  ],
  [
    {icon: 'chat-question-outline', text: 'When is loyalty cowardice?'},
    {icon: 'scale-balance', text: 'Make the case for envy'},
    {icon: 'pencil-outline', text: 'Let a tyrant defend himself'},
  ],
  [
    {icon: 'chat-question-outline', text: 'Is patriotism a useful lie?'},
    {icon: 'scale-balance', text: 'Justify a ban on billionaires'},
    {icon: 'pencil-outline', text: 'Write a saint’s darkest thought'},
  ],
];

function Welcome({
  examples,
  onSend,
  onPreset,
  busy,
}: {
  examples: typeof generalExamples;
  onSend: (text: string) => void;
  /** Starts a message with this instruction, for the user to finish. */
  onPreset: (prompt: string) => void;
  busy: boolean;
}) {
  const c = useSimpleColors();
  const {promptPresets: copy} = useContext(L10nContext);
  return (
    <ScrollView
      scrollsChildToFocus={false}
      contentContainerStyle={styles.centered}
      keyboardShouldPersistTaps="handled">
      <View style={styles.welcome}>
        <MimirMark size={64} />
        <Text
          accessibilityRole="header"
          style={[styles.title, {color: c.text}]}>
          Welcome to Mimir
        </Text>
        <View
          testID="suggested-prompts-row"
          style={[styles.suggestions, {backgroundColor: c.surface}]}>
          {examples.map(({icon, text}, index) => (
            <Pressable
              key={text}
              testID={`suggested-prompt-chip-${index}`}
              onPress={() => onSend(text)}
              accessibilityRole="button"
              disabled={busy}
              style={({pressed}) => [
                styles.example,
                {
                  borderTopWidth: index === 0 ? 0 : StyleSheet.hairlineWidth,
                  borderColor: c.raised,
                },
                pressed && {backgroundColor: c.raised},
              ]}>
              <Icon name={icon} size={21} color={c.accent} />
              <Text
                adjustsFontSizeToFit
                numberOfLines={1}
                style={[styles.exampleText, {color: c.text}]}>
                {text}
              </Text>
              <Icon name="arrow-top-right" size={16} color={c.muted} />
            </Pressable>
          ))}
        </View>
        <View style={styles.presets}>
          {promptPresets(copy).map(({id, label, prompt}) => (
            <Pressable
              key={id}
              testID={`prompt-preset-${id}`}
              onPress={() => onPreset(prompt)}
              accessibilityRole="button"
              disabled={busy}
              style={({pressed}) => [
                styles.preset,
                {borderColor: c.border},
                pressed && {backgroundColor: c.raised},
              ]}>
              <Text style={[styles.presetText, {color: c.text}]}>{label}</Text>
            </Pressable>
          ))}
        </View>
      </View>
    </ScrollView>
  );
}

/** Says that the next question is about documents, and ends that. */
const AskedDocuments = observer(({busy}: {busy: boolean}) => {
  const c = useSimpleColors();
  const {documentChat: copy} = useContext(L10nContext);
  const {asked, isSearching} = documentStore;
  if (asked.length === 0) {
    return null;
  }
  return (
    <View
      testID="asked-documents"
      style={[styles.asked, {backgroundColor: c.surface}]}>
      <Icon name="file-document-outline" size={18} color={c.accent} />
      <Text
        accessibilityLiveRegion="polite"
        numberOfLines={2}
        style={[styles.askedText, {color: c.text}]}>
        {busy && isSearching
          ? copy.searching
          : asked.length === 1
            ? t(copy.askingOne, {name: asked[0].title})
            : t(copy.asking, {count: asked.length})}
      </Text>
      <IconAction
        name="close"
        label={copy.stopAsking}
        testID="documents-ask-end"
        disabled={busy}
        onPress={() => documentStore.setAsking(null)}
      />
    </View>
  );
});

/** Says what sending an edited question does, and ends the editing. */
function EditingQuestion({
  busy,
  onCancel,
}: {
  busy: boolean;
  onCancel: () => void;
}) {
  const c = useSimpleColors();
  const {editQuestion: copy} = useContext(L10nContext);
  return (
    <View
      testID="editing-question"
      style={[styles.asked, {backgroundColor: c.surface}]}>
      <Icon name="pencil-outline" size={18} color={c.accent} />
      <Text
        accessibilityLiveRegion="polite"
        style={[styles.askedText, {color: c.text}]}>
        {copy.notice}
      </Text>
      <IconAction
        name="close"
        label={copy.cancel}
        testID="edit-question-cancel"
        disabled={busy}
        onPress={onCancel}
      />
    </View>
  );
}

const Composer = observer(
  ({
    busy,
    send,
    stop,
    draftKey,
    inputRef,
    askDocuments,
    edit,
  }: {
    busy: boolean;
    /** Shown instead of the draft, which stays saved until the edit ends. */
    edit?: {text: string; canSend: boolean; onChange: (text: string) => void};
    inputRef: React.RefObject<React.ComponentRef<typeof TextInput> | null>;
    askDocuments: () => void;
    send: (text: string) => void;
    stop: () => void;
    draftKey: string;
  }) => {
    const c = useSimpleColors();
    const l10n = useContext(L10nContext);
    const draft = edit ? edit.text : chatSessionStore.getDraft(draftKey);
    const update = (value: string) => {
      if (edit) {
        edit.onChange(value);
      } else {
        chatSessionStore.saveDraft(draftKey, value);
      }
    };
    const blocked = !draft.trim() || edit?.canSend === false;
    const voice = useVoiceCapture({
      onTranscript: text => {
        const current = edit ? edit.text : chatSessionStore.getDraft(draftKey);
        update([current, text].filter(Boolean).join(' '));
      },
    });
    const error = asrStore.lastError;
    useEffect(() => {
      if (!error) {
        return;
      }
      const messages = {
        permission_denied: l10n.voiceInput.errorPermissionDenied,
        permission_blocked: l10n.voiceInput.errorPermissionBlocked,
        transcribe_failed: l10n.voiceInput.errorTranscribeFailed,
        not_installed: l10n.voiceInput.errorNotInstalled,
        insufficient_memory: l10n.voiceInput.errorInsufficientMemory,
        mic_unavailable: l10n.voiceInput.errorMicUnavailable,
        transcript_partial: l10n.voiceInput.errorTranscriptPartial,
      };
      Alert.alert('Dictation', messages[error], [
        {text: 'Close', onPress: () => asrStore.resetCapture()},
        ...(error === 'permission_blocked'
          ? [
              {
                text: 'Open settings',
                onPress: () => {
                  asrStore.resetCapture();
                  openMicSettings();
                },
              },
            ]
          : []),
      ]);
    }, [error, l10n]);

    if (
      asrStore.captureState === 'recording' ||
      asrStore.captureState === 'transcribing'
    ) {
      return <VoiceRecordingBar onCancel={voice.cancel} onStop={voice.stop} />;
    }
    const submit = () => {
      if (busy || blocked) {
        return;
      }
      send(draft.trim());
      if (!edit) {
        update('');
      }
    };

    return (
      <View
        style={[
          styles.composer,
          {backgroundColor: c.surface, borderColor: c.raised},
        ]}>
        <TextInput
          ref={inputRef}
          accessibilityLabel="Message input"
          testID="chat-input"
          multiline
          placeholder="Message Mimir"
          placeholderTextColor={c.muted}
          underlineColorAndroid="transparent"
          selectionColor={c.accent}
          value={draft}
          onChangeText={update}
          style={[styles.input, {color: c.text}]}
        />
        {documentStore.asked.length === 0 && (
          <IconAction
            name="file-document-outline"
            label={l10n.documentChat.ask}
            testID="documents-ask"
            disabled={busy}
            onPress={askDocuments}
          />
        )}
        {asrStore.asrAvailable ? (
          <MicButton onStart={voice.start} style={styles.mic} />
        ) : (
          <IconAction
            name="microphone-outline"
            label="Dictate message"
            onPress={() =>
              Alert.alert(
                'Offline dictation unavailable',
                'Type your message, or use the microphone on your keyboard.',
              )
            }
          />
        )}
        <IconAction
          name={busy ? 'stop' : 'arrow-up'}
          label={busy ? 'Stop response' : 'Send message'}
          testID={busy ? 'stop-button' : 'send-button'}
          disabled={!busy && blocked}
          filled
          onPress={busy ? stop : submit}
        />
      </View>
    );
  },
);

export const SimpleChat = observer(() => {
  const navigation = useNavigation<DrawerNavigationProp<ParamListBase>>();
  const insets = useSafeAreaInsets();
  const {width} = useWindowDimensions();
  const wide = width >= 900;
  const c = useSimpleColors();
  const {
    documentChat: copy,
    documents: documentCopy,
    savedChats: savedCopy,
    promptPresets: presetCopy,
    editQuestion: editCopy,
    answerWith: answerCopy,
  } = useContext(L10nContext);
  const current = useRef<{
    createdAt: number;
    id: string;
    sessionId: string;
  } | null>(null);
  const {handleSendPress, handleStopPress} = useChatSession(
    current,
    user,
    assistant,
  );
  const [sending, setSending] = useState(false);
  const [switching, setSwitching] = useState(false);
  const switchStopped = useRef(false);
  const [starterGroup, setStarterGroup] = useState(() =>
    Math.floor(Math.random() * candidExamples.length),
  );
  const sendingRef = useRef(false);
  const inputRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const active = modelStore.activeModel;
  const ready = Boolean(
    active &&
    active.origin !== ModelOrigin.REMOTE &&
    modelStore.engine &&
    !modelStore.isContextLoading,
  );
  const loadingLocal =
    modelStore.isContextLoading &&
    !!modelStore.loadingModel &&
    modelStore.loadingModel.origin !== ModelOrigin.REMOTE;
  const canSend = ready || loadingLocal;
  const busy =
    sending ||
    switching ||
    chatSessionStore.isGenerating ||
    chatSessionStore.isStopping;
  const messages = chatSessionStore.currentSessionMessages.slice();
  const unreadable = chatSessionStore.currentSessionUnreadable;
  const draftKey = chatSessionStore.activeSessionId ?? NEW_CHAT_DRAFT_KEY;

  const [edit, setEdit] = useState<{
    chat: string;
    id: string;
    text: string;
  } | null>(null);
  const question = messages.find(
    (message): message is MessageType.Text =>
      message.type === 'text' && message.author.id === user.id,
  );
  // This interface sends no images, so an edit would drop them.
  const editable =
    question && !question.metadata?.damaged && !question.imageUris?.length
      ? question
      : undefined;
  const editing =
    edit && edit.chat === draftKey && edit.id === editable?.id ? edit : null;
  const latest = messages[0];
  const answered =
    latest && latest.author.id !== user.id && !latest.metadata?.system;

  /** Searches the documents that the question was asked about. */
  const promptFor = (text: string): SendOptions['preparePrompt'] => {
    const documents = documentStore.asked;
    if (documents.length === 0) {
      return undefined;
    }
    return async room => {
      try {
        const {
          text: prompt,
          sources,
          skipped,
        } = await documentStore.prepareQuestion(text, documents, room);
        return {
          text: prompt,
          metadata: {sources, ...(skipped && {skippedDocuments: skipped})},
        };
      } catch (error) {
        console.warn('The documents were not searched:', error);
        return {
          notice:
            error instanceof DocumentQuestionError
              ? copy[error.reason]
              : documentErrorText(error, documentCopy.errors, copy.failed),
        };
      }
    };
  };

  // Dropping an old lookup must not close the store. Other screens use it.
  const documentLookup = useRef(0);
  useEffect(() => {
    const invalidate = () => {
      documentLookup.current += 1;
    };
    const unsubscribe = navigation.addListener('blur', invalidate);
    return () => {
      unsubscribe();
      invalidate();
    };
  }, [navigation, draftKey]);

  const askDocuments = async () => {
    const request = ++documentLookup.current;
    const sessionId = chatSessionStore.activeSessionId;
    const isCurrent = () =>
      documentLookup.current === request &&
      chatSessionStore.activeSessionId === sessionId;
    try {
      // The list is only read when it is needed, not at each start of the app.
      if (
        !documentStore.isLoaded ||
        documentStore.searchModelState === 'checking'
      ) {
        await documentStore.open();
      }
    } catch {
      if (isCurrent()) Alert.alert(documentCopy.openFailed);
      return;
    }
    if (!isCurrent()) return;
    if (documentStore.searchable.length > 0) {
      documentStore.setAsking('all');
    } else {
      Keyboard.dismiss();
      navigation.navigate(ROUTES.DOCUMENTS, undefined, {merge: true});
    }
  };

  const send = async (text: string) => {
    if (unreadable || !canSend || busy || sendingRef.current || !text.trim()) {
      return;
    }
    await deliver(text);
  };

  const deliver = async (text: string) => {
    sendingRef.current = true;
    setSending(true);
    Keyboard.dismiss();
    const from = chatSessionStore.activeSessionId;
    try {
      const preparePrompt = promptFor(text);
      await handleSendPress(
        {type: 'text', text},
        {localChatOnly: true, ...(preparePrompt && {preparePrompt})},
      );
    } catch {
      chatSessionStore.restoreUnsentText(from, text);
      Alert.alert(
        'Message could not be sent',
        'Try sending your message again.',
      );
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const startEdit = () => {
    if (editable) {
      setEdit({chat: draftKey, id: editable.id, text: editable.text});
      inputRef.current?.focus();
    }
  };

  /** Replaces the last question and its answer with the edited question. */
  const sendEdit = async (text: string) => {
    // A model that is still loading can fail, and the old answer would be gone.
    if (!editing || !ready || busy || sendingRef.current) {
      return;
    }
    await replaceQuestion(editing.id, text, editCopy);
  };

  /** Loads another model, then lets it answer the last question again. */
  const answerWith = async (model: Model) => {
    if (!editable || !ready || busy || sendingRef.current) {
      return;
    }
    const from = chatSessionStore.activeSessionId;
    sendingRef.current = true;
    switchStopped.current = false;
    setSwitching(true);
    const loaded = await activate(model);
    sendingRef.current = false;
    setSwitching(false);
    // The old answer goes only when the new model can replace it.
    if (
      loaded &&
      !switchStopped.current &&
      chatSessionStore.activeSessionId === from
    ) {
      await replaceQuestion(editable.id, editable.text, answerCopy);
    }
  };

  const stop = () => {
    if (switching) {
      switchStopped.current = true;
    } else {
      handleStopPress();
    }
  };

  const replaceQuestion = async (
    id: string,
    text: string,
    failure: {failedTitle: string; failed: string},
  ) => {
    const from = chatSessionStore.activeSessionId;
    sendingRef.current = true;
    setSending(true);
    try {
      await chatSessionStore.removeMessagesFromId(id, true);
    } catch {
      setSending(false);
      Alert.alert(failure.failedTitle, failure.failed);
      return;
    } finally {
      sendingRef.current = false;
    }
    setEdit(null);
    if (chatSessionStore.activeSessionId !== from) {
      // The old question is gone, so its replacement waits in its own chat.
      setSending(false);
      chatSessionStore.restoreUnsentText(from, text);
      return;
    }
    await deliver(text);
  };

  const startPreset = (prompt: string) => {
    const draft = chatSessionStore.getDraft(draftKey);
    chatSessionStore.saveDraft(
      draftKey,
      applyPreset(presetCopy, prompt, draft),
    );
    inputRef.current?.focus();
  };

  const readAgain = () => {
    const id = chatSessionStore.activeSessionId;
    if (id) {
      chatSessionStore.setActiveSession(id);
    }
  };

  const newChat = () => {
    // Two blank chats have the same draft key.
    documentLookup.current += 1;
    setStarterGroup(group => (group + 1) % candidExamples.length);
    Keyboard.dismiss();
    chatSessionStore.clearDraft(NEW_CHAT_DRAFT_KEY);
    chatSessionStore.resetActiveSession();
    // resetActiveSession preserves a previous Pal for the legacy interface.
    chatSessionStore.setActivePal(undefined);
    documentStore.setAsking(null);
  };

  const headerModel = loadingLocal ? modelStore.loadingModel : active;
  const modelName =
    headerModel && headerModel.origin !== ModelOrigin.REMOTE
      ? labelFor(headerModel)
      : 'Mimir';
  const loadingLabel = 'Loading model…';
  return (
    <KeyboardAvoidingView
      testID="simple-chat"
      behavior="padding"
      style={[
        styles.page,
        {backgroundColor: c.canvas, paddingTop: insets.top},
      ]}>
      <View
        style={[
          styles.headerBar,
          wide && styles.headerBarWide,
          {borderColor: c.raised},
        ]}>
        <View
          style={[styles.header, !canSend && wide && styles.headerSetupWide]}>
          <IconAction
            name="menu"
            label="Open chat history"
            testID="menu-button"
            onPress={() => {
              Keyboard.dismiss();
              navigation.openDrawer();
            }}
          />
          <Pressable
            onPress={() =>
              // merge keeps the kind filter chosen on that page.
              navigation.navigate(ROUTES.MODELS, undefined, {merge: true})
            }
            accessibilityRole="button"
            accessibilityLabel={`Switch model, ${modelName}`}
            accessibilityValue={loadingLocal ? {text: loadingLabel} : undefined}
            testID="switch-model"
            style={styles.modelAction}>
            <Text style={[styles.modelName, {color: c.text}]} numberOfLines={1}>
              {loadingLocal ? loadingLabel : modelName}
            </Text>
            <Icon name="chevron-down" size={16} color={c.muted} />
          </Pressable>
          {canSend && !unreadable && (
            <>
              <ChatThinking
                key={`thinking-${draftKey}`}
                model={headerModel}
                disabled={busy}
              />
              <ChatInstructions key={draftKey} disabled={busy} />
            </>
          )}
          <IconAction
            name="square-edit-outline"
            label="New chat"
            testID="new-chat"
            disabled={busy}
            onPress={newChat}
          />
        </View>
      </View>
      {canSend && !unreadable && <ContextBar messages={messages} />}
      <View
        style={[
          styles.column,
          !canSend && wide && styles.columnSetupWide,
          {paddingBottom: Math.max(insets.bottom, 8)},
        ]}>
        {unreadable ? (
          <View style={styles.unreadable}>
            <ReadFailure
              testID="chat-failed"
              text={savedCopy.chatFailed}
              onRetry={readAgain}
            />
          </View>
        ) : messages.length || (sending && chatSessionStore.activeSessionId) ? (
          <Conversation
            key={draftKey}
            messages={messages}
            generating={busy && !switching}
            compactHeight={wide && canSend}
            openAtNewest={Boolean(chatSessionStore.activeSessionId)}
            onRetry={canSend && !busy && !editing ? send : undefined}
            editableId={editable?.id}
            onEdit={canSend && !busy && !editing ? startEdit : undefined}
            footer={
              answered && editable && ready && !busy && !editing ? (
                <AnswerWith onPick={answerWith} />
              ) : undefined
            }
            onOpenSource={({docId, page, charStart, charEnd}) =>
              navigation.navigate(ROUTES.DOCUMENT, {
                id: docId,
                page,
                charStart,
                charEnd,
              })
            }
          />
        ) : ready ? (
          <Welcome
            examples={
              active && isUncensoredModel(active)
                ? candidExamples[starterGroup]
                : generalExamples
            }
            onSend={send}
            onPreset={startPreset}
            busy={busy}
          />
        ) : null}
        {unreadable && canSend ? null : canSend ? (
          <>
            {editing && (
              <EditingQuestion busy={busy} onCancel={() => setEdit(null)} />
            )}
            <AskedDocuments busy={busy} />
            <Composer
              key={draftKey}
              busy={busy}
              send={editing ? sendEdit : send}
              edit={
                editing
                  ? {
                      text: editing.text,
                      canSend: ready,
                      onChange: value => setEdit({...editing, text: value}),
                    }
                  : undefined
              }
              stop={stop}
              draftKey={draftKey}
              inputRef={inputRef}
              askDocuments={askDocuments}
            />
          </>
        ) : (
          <View
            style={
              messages.length || unreadable ? styles.reconnect : styles.setup
            }>
            <StartModel />
          </View>
        )}
      </View>
    </KeyboardAvoidingView>
  );
});

const styles = StyleSheet.create({
  page: {flex: 1},
  column: {width: '100%', maxWidth: 760, alignSelf: 'center', flex: 1},
  columnSetupWide: {maxWidth: 1232},
  headerBar: {
    width: '100%',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerBarWide: {borderBottomWidth: 0},
  header: {
    width: '100%',
    maxWidth: 760,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 56,
    paddingHorizontal: 8,
  },
  headerSetupWide: {maxWidth: 1232},
  modelAction: {
    flex: 1,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 4,
  },
  modelName: {fontSize: 17, fontWeight: '600', flexShrink: 1},
  centered: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 20,
  },
  welcome: {
    width: '100%',
    maxWidth: 492,
    alignSelf: 'center',
    alignItems: 'center',
  },
  title: {
    fontSize: 26,
    lineHeight: 33,
    fontWeight: '600',
    letterSpacing: -0.6,
    textAlign: 'center',
    marginTop: 16,
    marginBottom: 24,
  },
  suggestions: {
    alignSelf: 'stretch',
    borderRadius: 16,
    overflow: 'hidden',
    paddingHorizontal: 16,
  },
  example: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
  },
  exampleText: {flex: 1, fontSize: 16, lineHeight: 23},
  presets: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
    marginTop: 16,
  },
  preset: {
    minHeight: 48,
    justifyContent: 'center',
    borderWidth: 1,
    borderRadius: 24,
    paddingHorizontal: 16,
  },
  presetText: {fontSize: 15, lineHeight: 21},
  asked: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 12,
    borderRadius: 12,
    marginHorizontal: 12,
    marginBottom: 8,
  },
  askedText: {flex: 1, fontSize: 14, lineHeight: 21},
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    padding: 4,
    borderRadius: 28,
    borderWidth: StyleSheet.hairlineWidth,
    marginHorizontal: 12,
    marginBottom: 4,
  },
  input: {
    flex: 1,
    minHeight: 48,
    maxHeight: 142,
    paddingHorizontal: 12,
    paddingVertical: 12,
    fontSize: 17,
    lineHeight: 23,
  },
  mic: {width: 48, height: 48},
  unreadable: {flex: 1, justifyContent: 'center', paddingHorizontal: 24},
  setup: {flex: 1, justifyContent: 'center'},
  reconnect: {maxHeight: '55%'},
});
