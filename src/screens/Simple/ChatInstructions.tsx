import React, {useContext, useState} from 'react';
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {observer} from 'mobx-react';
import {KeyboardAvoidingView} from 'react-native-keyboard-controller';

import {chatSessionStore} from '../../store';
import {L10nContext} from '../../utils';

import {IconAction} from './Controls';
import {useSimpleColors} from './theme';

// The instructions go to the model with every question, so a long text would
// take the room of the chat on a phone.
const MAX_LENGTH = 2000;

/** Opens the user's own system prompt for the open chat. */
export const ChatInstructions = observer(({disabled}: {disabled: boolean}) => {
  const c = useSimpleColors();
  const {chatInstructions: copy, common} = useContext(L10nContext);
  const saved = chatSessionStore.systemPrompt;
  const [text, setText] = useState<string | null>(null);
  const close = () => setText(null);

  const save = async () => {
    try {
      await chatSessionStore.setSystemPrompt(text ?? '');
      close();
    } catch (error) {
      console.warn('The chat instructions were not saved:', error);
      Alert.alert(copy.saveFailed);
    }
  };

  return (
    <>
      <IconAction
        name={saved ? 'text-box-check-outline' : 'text-box-outline'}
        label={saved ? copy.openSet : copy.open}
        testID="chat-instructions"
        disabled={disabled}
        onPress={() => setText(saved)}
      />
      {text !== null && (
        <Modal transparent animationType="fade" onRequestClose={close}>
          <KeyboardAvoidingView behavior="padding" style={styles.overlay}>
            <ScrollView
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.centered}>
              <View
                accessibilityViewIsModal
                style={[styles.panel, {backgroundColor: c.surface}]}>
                <Text
                  accessibilityRole="header"
                  style={[styles.title, {color: c.text}]}>
                  {copy.title}
                </Text>
                <Text style={[styles.hint, {color: c.muted}]}>{copy.hint}</Text>
                <TextInput
                  accessibilityLabel={copy.title}
                  testID="chat-instructions-input"
                  autoFocus
                  multiline
                  maxLength={MAX_LENGTH}
                  placeholder={copy.placeholder}
                  placeholderTextColor={c.muted}
                  underlineColorAndroid="transparent"
                  selectionColor={c.accent}
                  value={text}
                  onChangeText={setText}
                  style={[
                    styles.input,
                    {color: c.text, backgroundColor: c.canvas},
                  ]}
                />
                <View style={styles.actions}>
                  {[
                    {label: common.cancel, onPress: close},
                    {label: common.save, onPress: save, filled: true},
                  ].map(({label, onPress, filled}) => (
                    <Pressable
                      key={label}
                      accessibilityRole="button"
                      onPress={onPress}
                      style={({pressed}) => [
                        styles.button,
                        filled && {backgroundColor: c.accent},
                        pressed && styles.pressed,
                      ]}>
                      <Text
                        style={[
                          styles.buttonText,
                          {color: filled ? c.onAccent : c.text},
                        ]}>
                        {label}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            </ScrollView>
          </KeyboardAvoidingView>
        </Modal>
      )}
    </>
  );
});

const styles = StyleSheet.create({
  overlay: {flex: 1, backgroundColor: 'rgba(0, 0, 0, 0.6)'},
  centered: {flexGrow: 1, justifyContent: 'center', padding: 16},
  panel: {
    width: '100%',
    maxWidth: 560,
    alignSelf: 'center',
    borderRadius: 16,
    padding: 16,
    gap: 12,
  },
  title: {fontSize: 22, lineHeight: 28, fontWeight: '600'},
  hint: {fontSize: 15, lineHeight: 22},
  input: {
    minHeight: 120,
    maxHeight: 240,
    borderRadius: 12,
    padding: 12,
    fontSize: 17,
    lineHeight: 23,
    textAlignVertical: 'top',
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 8,
  },
  button: {
    minHeight: 48,
    justifyContent: 'center',
    borderRadius: 24,
    paddingHorizontal: 20,
  },
  buttonText: {fontSize: 16, fontWeight: '600'},
  pressed: {opacity: 0.7},
});
