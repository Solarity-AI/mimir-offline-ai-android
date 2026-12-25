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
import {t} from '../../locales';
import {modelStore} from '../../store';
import {L10nContext} from '../../utils';
import {ANSWER_REPORT_URL, formatAnswerReport} from '../../utils/answerReport';
import {userId, visibleStepContent} from '../../utils/chat';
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

const ReportAnswer = ({replies}: {replies: {content: string}[]}) => {
  const c = useSimpleColors();
  const l10n = useContext(L10nContext);
  const copy = l10n.components.answerReport;
  const answer = replies
    .map(reply => reply.content)
    .filter(content => content && content !== EMPTY_REPLY)
    .join('\n\n');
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

const MessageRow = observer(
  ({
    message,
    busy,
    retryQuestion,
    onRetry,
    onOpenSource,
  }: {
    message: MessageType.Any;
    busy: boolean;
    retryQuestion?: string;
    onRetry?: (text: string) => void;
    onOpenSource?: OpenSource;
  }) => {
    const c = useSimpleColors();
    const l10n = useContext(L10nContext);
    const interrupted = message.metadata?.interrupted === true;
    const recovery = (interrupted || retryQuestion) && (
      <View>
        <Text style={[styles.label, {color: c.muted}]}>
          {l10n.components.bubble.interrupted}
        </Text>
        {retryQuestion && (
          <Pressable
            accessibilityRole="button"
            disabled={!onRetry}
            onPress={() => onRetry?.(retryQuestion)}
            style={styles.disclosure}>
            <Text style={[styles.label, {color: onRetry ? c.accent : c.muted}]}>
              {l10n.chat.tryAgain}
            </Text>
          </Pressable>
        )}
      </View>
    );
    // An answer with its result is finished, also while another chat is answered.
    const generating = busy && !message.metadata?.completionResult;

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
        return {
          ...readChatReply({
            content: visibleStepContent(step),
            reasoningContent: step.reasoningContent,
            partial: partial || interrupted,
          }),
          partial,
        };
      });
      return (
        <View testID="ai-message" style={styles.response}>
          {replies.map((reply, i) => (
            <Reply key={i} {...reply} />
          ))}
          {recovery}
          {!generating && (
            <Sources
              replies={replies}
              metadata={message.metadata}
              onOpen={onOpenSource}
            />
          )}
          {!generating && <ReportAnswer replies={replies} />}
        </View>
      );
    }
    if (message.type === 'text') {
      if (message.author.id !== userId && !message.metadata?.system) {
        const completion = message.metadata?.completionResult;
        const reply = readChatReply({
          text: message.text,
          content: completion?.content,
          reasoningContent: completion?.reasoning_content,
          partial: interrupted,
        });
        return (
          <View testID="ai-message" style={styles.response}>
            <Reply {...reply} />
            {recovery}
            {!generating && <ReportAnswer replies={[reply]} />}
          </View>
        );
      }
      return (
        <View
          testID={message.author.id === userId ? 'user-message' : 'chat-notice'}
          style={[
            message.author.id === userId ? styles.outgoing : styles.notice,
            {backgroundColor: c.surface},
          ]}>
          <Text selectable style={[styles.body, {color: c.text}]}>
            {message.text}
          </Text>
          {recovery}
        </View>
      );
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
  compactHeight = false,
  onOpenSource,
}: {
  messages: MessageType.Any[];
  generating: boolean;
  openAtNewest?: boolean;
  onRetry?: (text: string) => void;
  /** Size the list to its messages, so a short chat ends at the composer. */
  compactHeight?: boolean;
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
    if (message.metadata?.interrupted) {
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
