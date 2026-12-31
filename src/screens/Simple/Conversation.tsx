import React, {useContext, useLayoutEffect, useRef, useState} from 'react';
import {
  Alert,
  FlatList,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import {observer} from 'mobx-react';
import Clipboard from '@react-native-clipboard/clipboard';
import DeviceInfo from 'react-native-device-info';
import Icon from 'react-native-vector-icons/MaterialCommunityIcons';

import {citationsIn, type AnswerSource} from '../../services/rag/cite';
import {EMPTY_REPLY, readChatReply} from '../../services/templates';
import {isInterruptedReply} from '../../services/templates/chatReply';
import {t} from '../../locales';
import {modelStore} from '../../store';
import {L10nContext} from '../../utils';
import {ANSWER_REPORT_URL, formatAnswerReport} from '../../utils/answerReport';
import {userId, visibleStepContent} from '../../utils/chat';
import type {PersistedTurnTimings} from '../../utils/completionTypes';
import {finiteNumber} from '../../utils/finite';
import {MessageType} from '../../utils/types';
import {useSimpleColors} from './theme';

const initialRows = 10;
const listOrigin = {x: 0, y: 0};

// Keep generated links and images inert. Format ordinary emphasis without
// interpreting code examples or changing what is stored in chat history.
const answerText = (value: string) =>
  value.includes('`') || !value.includes('**')
    ? value
    : value.split(/(\*\*[^*\n]+\*\*)/g).map((part, i) =>
        i % 2 ? (
          <Text key={i} style={styles.strong}>
            {part.slice(2, -2)}
          </Text>
        ) : (
          part
        ),
      );

const Reply = ({
  content,
  reasoning,
  partial,
}: {
  content: string;
  reasoning: string;
  partial?: boolean;
}) => {
  const c = useSimpleColors();
  const [expanded, setExpanded] = useState(false);
  return (
    <View>
      {Boolean(reasoning) && (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{expanded}}
          onPress={() => setExpanded(v => !v)}
          style={styles.disclosure}>
          <Icon
            name={expanded ? 'chevron-down' : 'chevron-right'}
            size={18}
            color={c.muted}
          />
          <Text style={[styles.label, {color: c.muted}]}>Thinking</Text>
        </Pressable>
      )}
      {expanded && Boolean(reasoning) && (
        <Text
          selectable
          style={[styles.reasoning, {color: c.muted, borderColor: c.raised}]}>
          {reasoning}
        </Text>
      )}
      {content ? (
        <Text selectable style={[styles.body, {color: c.text}]}>
          {partial ? content : answerText(content)}
        </Text>
      ) : partial && !reasoning ? (
        <Text
          accessibilityLiveRegion="polite"
          style={[styles.label, {color: c.muted}]}>
          Writing…
        </Text>
      ) : null}
    </View>
  );
};

const Interrupted = ({
  onRetry,
  disabled,
}: {
  onRetry?: () => void;
  disabled: boolean;
}) => {
  const c = useSimpleColors();
  const l10n = useContext(L10nContext);
  return (
    <View testID="answer-interrupted">
      <Text style={[styles.label, {color: c.muted}]}>
        {l10n.components.bubble.interrupted}
      </Text>
      {onRetry && (
        <Pressable
          testID="answer-retry"
          accessibilityRole="button"
          accessibilityLabel={l10n.chat.tryAgain}
          accessibilityState={{disabled}}
          disabled={disabled}
          onPress={onRetry}
          style={styles.disclosure}>
          <Icon
            name="refresh"
            size={18}
            color={disabled ? c.muted : c.accent}
          />
          <Text style={[styles.label, {color: disabled ? c.muted : c.accent}]}>
            {l10n.chat.tryAgain}
          </Text>
        </Pressable>
      )}
    </View>
  );
};

const Damaged = () => {
  const c = useSimpleColors();
  const {savedChats: copy} = useContext(L10nContext);
  return (
    <Text testID="message-damaged" style={[styles.label, {color: c.muted}]}>
      {copy.messageDamaged}
    </Text>
  );
};

/** The view explains an incomplete answer itself, so its text can stay empty. */
const withoutEmptyReply = <T extends {content: string}>(reply: T): T =>
  reply.content === EMPTY_REPLY ? {...reply, content: ''} : reply;

type OpenSource = (source: AnswerSource) => void;

/** The places in the documents that an answer names, each 1 tap away. */
const Sources = ({
  replies,
  metadata,
  onOpen,
}: {
  replies: {content: string}[];
  metadata: MessageType.Any['metadata'];
  onOpen?: OpenSource;
}) => {
  const c = useSimpleColors();
  const {documentChat: copy} = useContext(L10nContext);
  const sources: AnswerSource[] = metadata?.sources ?? [];
  const answer = replies.map(reply => reply.content).join('\n\n');
  if (!sources.length || !answer || answer === EMPTY_REPLY) {
    return null;
  }
  const cited = citationsIn(answer, sources);
  const skipped: number = metadata?.skippedDocuments ?? 0;
  const note = {color: c.muted};
  return (
    <View testID="answer-sources">
      {cited.length === 0 && (
        <Text style={[styles.label, note]}>{copy.noSource}</Text>
      )}
      {cited.map(source => {
        const {index, title, page, pageCount} = source;
        const hasPages = pageCount !== 1;
        return (
          <Pressable
            key={index}
            testID={`answer-source-${index}`}
            accessibilityRole="button"
            accessibilityLabel={t(
              hasPages ? copy.openSource : copy.openSourceNoPage,
              {index, title, page},
            )}
            onPress={() => onOpen?.(source)}
            style={styles.source}>
            <Icon name="file-document-outline" size={18} color={c.accent} />
            <Text
              numberOfLines={2}
              style={[styles.label, styles.sourceText, {color: c.accent}]}>
              {t(hasPages ? copy.source : copy.sourceNoPage, {
                index,
                title,
                page,
              })}
            </Text>
          </Pressable>
        );
      })}
      {skipped > 0 && (
        <Text style={[styles.label, note]}>
          {skipped === 1 ? copy.skippedOne : t(copy.skipped, {count: skipped})}
        </Text>
      )}
    </View>
  );
};

const answerIn = (replies: {content: string}[]) =>
  replies
    .map(reply => reply.content)
    .filter(content => content && content !== EMPTY_REPLY)
    .join('\n\n');

/** How fast the phone wrote the answer, as the engine measured it. */
const AnswerSpeed = ({
  replies,
  metadata,
}: {
  replies: {content: string}[];
  metadata: MessageType.Any['metadata'];
}) => {
  const c = useSimpleColors();
  const l10n = useContext(L10nContext);
  const timings: PersistedTurnTimings | undefined = metadata?.timings;
  const speed = finiteNumber(timings?.predicted_per_second);
  // 1 token takes no measurable time, so its speed would be a made-up number.
  if (!speed || speed < 0 || timings?.predicted_n === 1 || !answerIn(replies)) {
    return null;
  }
  return (
    <Text testID="answer-speed" style={[styles.label, {color: c.muted}]}>
      {t(l10n.components.bubble.tokensPerSec, {value: speed.toFixed(1)})}
    </Text>
  );
};

const ReportAnswer = ({replies}: {replies: {content: string}[]}) => {
  const c = useSimpleColors();
  const l10n = useContext(L10nContext);
  const copy = l10n.components.answerReport;
  const answer = answerIn(replies);
  if (!answer) {
    return null;
  }
  const report = () => {
    Clipboard.setString(
      formatAnswerReport({
        answer,
        appVersion: DeviceInfo.getVersion(),
        loadedModel: modelStore.activeModel?.name,
      }),
    );
    Linking.openURL(ANSWER_REPORT_URL).catch(() =>
      Alert.alert(copy.action, copy.openFailed),
    );
  };
  return (
    <Pressable
      accessibilityRole="button"
      testID="report-answer"
      onPress={() =>
        Alert.alert(copy.action, copy.message, [
          {text: l10n.common.cancel, style: 'cancel'},
          {text: copy.confirm, onPress: report},
        ])
      }
      style={styles.disclosure}>
      <Icon name="flag-outline" size={18} color={c.muted} />
      <Text style={[styles.label, {color: c.muted}]}>{copy.action}</Text>
    </Pressable>
  );
};

const EditQuestion = ({onPress}: {onPress: () => void}) => {
  const c = useSimpleColors();
  const {editQuestion: copy} = useContext(L10nContext);
  return (
    <Pressable
      testID="edit-question"
      accessibilityRole="button"
      accessibilityLabel={copy.editLabel}
      onPress={onPress}
      style={[styles.disclosure, styles.edit]}>
      <Icon name="pencil-outline" size={18} color={c.muted} />
      <Text style={[styles.label, {color: c.muted}]}>{copy.edit}</Text>
    </Pressable>
  );
};

const MessageRow = observer(
  ({
    message,
    busy,
    retryQuestion,
    onRetry,
    onEdit,
    onOpenSource,
  }: {
    message: MessageType.Any;
    busy: boolean;
    retryQuestion?: string;
    onRetry?: (text: string) => void;
    onEdit?: () => void;
    onOpenSource?: OpenSource;
  }) => {
    const c = useSimpleColors();
    const generating = busy && !message.metadata?.completionResult;
    const damaged = !!message.metadata?.damaged;
    const interrupted = !generating && isInterruptedReply(message, userId);
    const recovery = (interrupted || retryQuestion) && (
      <Interrupted
        onRetry={retryQuestion ? () => onRetry?.(retryQuestion) : undefined}
        disabled={!onRetry}
      />
    );

    if (message.type === 'assistant_turn') {
      const steps = message.steps ?? [];
      // A historical tool step can have no visible text of its own.
      const visible = steps.filter(
        (step, i) =>
          i === steps.length - 1 ||
          visibleStepContent(step) ||
          step.reasoningContent,
      );
      const replies = (visible.length ? visible : [{}]).map(step => {
        const partial =
          generating && (step.partial === true || steps.length === 0);
        const reply = {
          ...readChatReply({
            content: visibleStepContent(step),
            reasoningContent: step.reasoningContent ?? undefined,
            partial: partial || interrupted,
          }),
          partial,
        };
        return damaged ? withoutEmptyReply(reply) : reply;
      });
      return (
        <View testID="ai-message" style={styles.response}>
          {replies.map((reply, i) => (
            <Reply key={i} {...reply} />
          ))}
          {damaged && <Damaged />}
          {recovery}
          {!generating && (
            <Sources
              replies={replies}
              metadata={message.metadata}
              onOpen={onOpenSource}
            />
          )}
          {!generating && (
            <AnswerSpeed replies={replies} metadata={message.metadata} />
          )}
          {!generating && <ReportAnswer replies={replies} />}
        </View>
      );
    }
    if (message.type === 'text') {
      if (message.author.id !== userId && !message.metadata?.system) {
        const completion = message.metadata?.completionResult;
        const parsed = readChatReply({
          text: message.text,
          content: completion?.content,
          reasoningContent: completion?.reasoning_content,
          partial: interrupted,
        });
        const reply = damaged ? withoutEmptyReply(parsed) : parsed;
        return (
          <View testID="ai-message" style={styles.response}>
            <Reply {...reply} />
            {damaged && !reply.content && <Damaged />}
            {recovery}
            {!generating && (
              <AnswerSpeed replies={[reply]} metadata={message.metadata} />
            )}
            {!generating && <ReportAnswer replies={[reply]} />}
          </View>
        );
      }
      return (
        <>
          <View
            testID={
              message.author.id === userId ? 'user-message' : 'chat-notice'
            }
            style={[
              message.author.id === userId ? styles.outgoing : styles.notice,
              {backgroundColor: c.surface},
            ]}>
            <Text selectable style={[styles.body, {color: c.text}]}>
              {message.text}
            </Text>
            {recovery}
          </View>
          {onEdit && <EditQuestion onPress={onEdit} />}
        </>
      );
    }
    if (damaged) {
      return <Damaged />;
    }
    // Retain a useful history entry for older chats with attachments.
    const label =
      message.type === 'file' || message.type === 'image' ? message.name : '';
    return label ? (
      <Text style={[styles.label, {color: c.muted}]}>{label}</Text>
    ) : null;
  },
);

export function Conversation({
  messages,
  generating,
  openAtNewest = false,
  onRetry,
  editableId,
  onEdit,
  compactHeight = false,
  onOpenSource,
  footer,
}: {
  messages: MessageType.Any[];
  generating: boolean;
  openAtNewest?: boolean;
  onRetry?: (text: string) => void;
  /** The question that can be changed and sent again. */
  editableId?: string;
  onEdit?: () => void;
  /** Size the list to its messages, so a short chat ends at the composer. */
  compactHeight?: boolean;
  /** Shown below the last message. */
  footer?: React.ReactElement;
  /** Opens the place in a document that an answer names. */
  onOpenSource?: OpenSource;
}) {
  const {height} = useWindowDimensions();
  const latest = messages[0];
  const list = useRef<FlatList<MessageType.Any>>(null);
  const [opening] = useState(() =>
    openAtNewest && !generating && latest
      ? {id: latest.id, index: Math.max(0, messages.length - initialRows)}
      : undefined,
  );
  const followingLayout = useRef(!!opening);
  const stopFollowing = () => {
    followingLayout.current = false;
  };
  useLayoutEffect(() => {
    if (generating || latest?.id !== opening?.id) {
      followingLayout.current = false;
    }
  }, [generating, latest?.id, opening]);
  const ordered = [...messages].reverse();
  const retryQuestion = (message: MessageType.Any, index: number) => {
    if (message.type === 'text' && message.author.id === userId) {
      return !generating && message.id === latest?.id
        ? message.text
        : undefined;
    }
    if (
      !generating &&
      message.id === latest?.id &&
      isInterruptedReply(message, userId)
    ) {
      for (let i = index - 1; i >= 0; i--) {
        const prior = ordered[i];
        if (prior.type === 'text' && prior.author.id === userId) {
          return prior.text;
        }
      }
    }
    return undefined;
  };
  return (
    <FlatList
      ref={list}
      initialNumToRender={initialRows}
      initialScrollIndex={opening?.index}
      // Mount the newest batch, then align it using the measured native height.
      contentOffset={opening ? listOrigin : undefined}
      onContentSizeChange={(_, contentHeight) => {
        if (followingLayout.current && contentHeight > 0) {
          list.current?.scrollToOffset({
            offset: contentHeight,
            animated: false,
          });
        }
      }}
      onTouchStart={stopFollowing}
      onScrollBeginDrag={stopFollowing}
      scrollsChildToFocus={false}
      data={ordered}
      ListFooterComponent={footer}
      keyboardDismissMode="none"
      scrollsToTop={false}
      keyExtractor={message => message.id}
      style={compactHeight && styles.compactList}
      // The space scrolls away with a long chat and never depends on the
      // messages, so the 1st line stays in place while a reply grows.
      contentContainerStyle={[
        styles.messages,
        compactHeight && {
          paddingTop: Math.min(Math.round(height * 0.12), 140),
        },
      ]}
      keyboardShouldPersistTaps="handled"
      renderItem={({item, index}) => (
        <MessageRow
          message={item}
          busy={generating && item.id === latest?.id}
          retryQuestion={retryQuestion(item, index)}
          onRetry={onRetry}
          onEdit={item.id === editableId ? onEdit : undefined}
          onOpenSource={onOpenSource}
        />
      )}
    />
  );
}

const styles = StyleSheet.create({
  compactList: {flexGrow: 0, flexShrink: 1},
  messages: {paddingVertical: 12, paddingHorizontal: 16},
  outgoing: {
    alignSelf: 'flex-end',
    maxWidth: '89%',
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderRadius: 16,
    borderBottomRightRadius: 5,
    marginVertical: 8,
  },
  response: {alignSelf: 'stretch', marginVertical: 12},
  notice: {
    alignSelf: 'stretch',
    padding: 12,
    borderRadius: 12,
    marginVertical: 8,
  },
  body: {fontSize: 17, lineHeight: 26},
  strong: {fontWeight: '700'},
  label: {fontSize: 14, lineHeight: 21},
  disclosure: {
    alignSelf: 'flex-start',
    minHeight: 48,
    flexDirection: 'row',
    gap: 4,
    alignItems: 'center',
  },
  edit: {alignSelf: 'flex-end'},
  source: {
    alignSelf: 'flex-start',
    minHeight: 48,
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
  },
  sourceText: {flexShrink: 1},
  reasoning: {
    fontSize: 15,
    lineHeight: 23,
    marginBottom: 12,
    marginLeft: 8,
    paddingLeft: 12,
    borderLeftWidth: 2,
  },
});
