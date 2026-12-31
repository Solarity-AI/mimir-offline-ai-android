import React, {useContext, useState} from 'react';
import {Alert} from 'react-native';
import {observer} from 'mobx-react';

import {chatSessionStore} from '../../store';
import {L10nContext} from '../../utils';
import {resolveReasoningCapability} from '../../utils/reasoningCapability';
import type {Model} from '../../utils/types';

import {IconAction} from './Controls';

/** Turns thinking on or off for the open chat, if its model can think. */
export const ChatThinking = observer(
  ({model, disabled}: {model: Model | undefined; disabled: boolean}) => {
    const {chatThinking: copy} = useContext(L10nContext);
    const [saving, setSaving] = useState(false);
    // This interface runs only local models, so no server can know better.
    if (resolveReasoningCapability(model, {}).isReasoning !== 'yes') {
      return null;
    }
    const enabled = chatSessionStore.thinkingEnabled;

    const toggle = async () => {
      setSaving(true);
      try {
        await chatSessionStore.setThinkingEnabled(!enabled);
      } catch (error) {
        console.warn('The thinking setting was not saved:', error);
        Alert.alert(copy.saveFailed);
      } finally {
        setSaving(false);
      }
    };

    return (
      <IconAction
        name={enabled ? 'lightbulb-on-outline' : 'lightbulb-off-outline'}
        label={enabled ? copy.turnOff : copy.turnOn}
        testID="chat-thinking"
        disabled={disabled || saving}
        onPress={toggle}
      />
    );
  },
);
