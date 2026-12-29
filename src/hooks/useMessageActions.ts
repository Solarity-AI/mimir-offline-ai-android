import {useCallback} from 'react';

import Clipboard from '@react-native-clipboard/clipboard';

import {chatSessionStore, modelStore} from '../store';

import {derivedText} from '../utils/chat';
import {MessageType, User} from '../utils/types';

/**
 * Either a legacy `Text` message or an `AssistantTurn` row. Used by
 * Copy / TryAgain handlers — both shapes are first-class. Edit is
 * gated to `Text` only inside `handleEdit` (the single source of truth
 * for "edit disallowed on assistant_turn").
 */
type CopyableMessage = MessageType.Text | MessageType.AssistantTurn;

interface UseMessageActionsProps {
  user: User;
  messages: MessageType.Any[];
  handleSendPress: (message: MessageType.PartialText) => Promise<void>;
  setInputText?: (text: string) => void;
  setInputImages?: (images: string[]) => void;
}

export const useMessageActions = ({
  user,
  messages,
  handleSendPress,
  setInputText,
  setInputImages,
}: UseMessageActionsProps) => {
  const handleCopy = useCallback((message: CopyableMessage) => {
    if (message.type !== 'text' && message.type !== 'assistant_turn') {
      return;
    }
    Clipboard.setString(derivedText(message).trim());
  }, []);

  const handleEdit = useCallback(
    async (message: CopyableMessage) => {
      // Edit is intentionally disallowed on assistant_turn — this is
      // the single source of truth (no store-level guard).
      if (message.type !== 'text' || message.author.id !== user.id) {
        return;
      }

      // Enter edit mode and set input text and images
      chatSessionStore.enterEditMode(message.id);
      setInputText?.(message.text);
      setInputImages?.(message.imageUris || []);
    },
    [setInputText, setInputImages, user.id],
  );

  const handleTryAgain = useCallback(
    async (message: CopyableMessage) => {
      if (message.type !== 'text' && message.type !== 'assistant_turn') {
        return;
      }

      const index = messages.findIndex(row => row.id === message.id);
      if (index < 0) {
        return;
      }

      // The list is newest first. An answer retries the preceding question.
      const question =
        message.type === 'text' && message.author.id === user.id
          ? message
          : messages
              .slice(index + 1)
              .find(row => row.author.id === user.id && row.type === 'text');
      if (question?.type !== 'text') {
        return;
      }
      const {id, text, imageUris} = question;
      if (question !== message && !text) {
        return;
      }
      const sessionId = chatSessionStore.activeSessionId;
      const modelId = modelStore.activeModelId;
      await chatSessionStore.removeMessagesFromId(id, true);
      if (
        chatSessionStore.activeSessionId !== sessionId ||
        modelStore.activeModelId !== modelId
      ) {
        // Drafts only store text. Restore a question with images as a row.
        if (sessionId && imageUris?.length) {
          await chatSessionStore.addMessageToSession(sessionId, {
            ...question,
            id: '',
          });
        } else {
          chatSessionStore.restoreUnsentText(sessionId, text);
        }
        return;
      }
      await handleSendPress({
        text,
        type: 'text',
        imageUris: imageUris?.length ? imageUris : undefined,
      });
    },
    [messages, handleSendPress, user.id],
  );

  const handleTryAgainWith = useCallback(
    async (modelId: string, message: CopyableMessage) => {
      if (modelId === modelStore.activeModelId) {
        await handleTryAgain(message);
        return;
      }
      const model = modelStore.availableModels.find(m => m.id === modelId);
      if (model) {
        const sessionId = chatSessionStore.activeSessionId;
        await modelStore.selectModel(model);
        if (
          chatSessionStore.activeSessionId === sessionId &&
          modelStore.activeModelId === modelId
        ) {
          await handleTryAgain(message);
        }
      }
    },
    [handleTryAgain],
  );

  return {
    handleCopy,
    handleEdit,
    handleTryAgain,
    handleTryAgainWith,
  };
};
