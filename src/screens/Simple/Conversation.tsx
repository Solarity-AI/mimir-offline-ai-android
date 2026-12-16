import React, {useRef, useState} from 'react';
import {FlatList, Pressable, StyleSheet, Text, View} from 'react-native';
import {observer} from 'mobx-react';
import Icon from 'react-native-vector-icons/MaterialCommunityIcons';

import {readChatReply} from '../../services/templates';
import {userId, visibleStepContent} from '../../utils/chat';
import {MessageType} from '../../utils/types';
import {useSimpleColors} from './theme';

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

const MessageRow = observer(
  ({message, generating}: {message: MessageType.Any; generating: boolean}) => {
    const c = useSimpleColors();

    if (message.type === 'assistant_turn') {
      const steps = message.steps ?? [];
      // A historical tool step can have no visible text of its own.
      const visible = steps.filter(
        (step, i) =>
          i === steps.length - 1 ||
          visibleStepContent(step) ||
          step.reasoningContent,
      );
      return (
        <View testID="ai-message" style={styles.response}>
          {(visible.length ? visible : [{}]).map((step, i) => {
            const partial =
              generating && (step.partial === true || steps.length === 0);
            const reply = readChatReply({
              content: visibleStepContent(step),
              reasoningContent: step.reasoningContent,
              partial,
            });
            return <Reply key={i} {...reply} partial={partial} />;
          })}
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
        });
        return (
          <View testID="ai-message" style={styles.response}>
            <Reply {...reply} />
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
}: {
  messages: MessageType.Any[];
  generating: boolean;
}) {
  const list = useRef<FlatList<MessageType.Any>>(null);
  const latest = messages[0];
  const questionId = messages.find(row => row.author.id === userId)?.id;
  // Mount the newest row when reopening a long chat. Keep this index fixed
  // as new rows arrive so virtualized history can still be read normally.
  const [initialIndex] = useState(() =>
    messages.length > 10 ? messages.length - 1 : undefined,
  );
  // A short list already mounts all its rows. A nonzero initial index
  // would insert an estimated spacer as tall as the streaming reply.
  const revealSavedEnd = useRef(
    initialIndex === undefined && messages.length > 1 && !generating,
  );
  const handledQuestion = useRef(
    generating && latest?.id === questionId ? undefined : questionId,
  );
  const dragged = useRef(false);
  const questionLayout = useRef<{id: string; height: number} | undefined>(
    undefined,
  );
  const showEnd = () => {
    list.current?.getNativeScrollRef()?.scrollToEnd({animated: false});
  };
  return (
    <FlatList
      ref={list}
      data={[...messages].reverse()}
      initialScrollIndex={initialIndex}
      onScrollToIndexFailed={() => {
        // Row heights vary. The native view knows its laid-out end even
        // when the list has not yet measured the exact reopening index.
        if (!dragged.current) {
          showEnd();
        }
      }}
      keyExtractor={message => message.id}
      contentContainerStyle={styles.messages}
      keyboardShouldPersistTaps="handled"
      onScrollBeginDrag={() => {
        dragged.current = true;
        handledQuestion.current = questionId;
      }}
      onContentSizeChange={(_, height) => {
        if (revealSavedEnd.current) {
          revealSavedEnd.current = false;
          if (!dragged.current && !generating) {
            showEnd();
          }
        }
        if (latest && latest.id === questionId) {
          questionLayout.current = {id: questionId, height};
        }
        if (
          generating &&
          latest?.type === 'assistant_turn' &&
          questionId &&
          handledQuestion.current !== questionId
        ) {
          // Reveal the new reply once. Later text and expanded thinking
          // grow below a top-origin viewport without moving the reader.
          handledQuestion.current = questionId;
          const previous = questionLayout.current;
          if (previous?.id === questionId) {
            // The end of the question precedes the start of this answer,
            // including when the first delivered chunk fills several screens.
            list.current?.scrollToOffset({
              offset: previous.height,
              animated: false,
            });
          } else {
            showEnd();
          }
        }
      }}
      renderItem={({item}) => (
        <MessageRow
          message={item}
          generating={generating && item.id === latest?.id}
        />
      )}
    />
  );
}

const styles = StyleSheet.create({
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
  reasoning: {
    fontSize: 15,
    lineHeight: 23,
    marginBottom: 12,
    marginLeft: 8,
    paddingLeft: 12,
    borderLeftWidth: 2,
  },
});
