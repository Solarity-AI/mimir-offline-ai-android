import React, {useContext, useState} from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {observer} from 'mobx-react';
import Icon from 'react-native-vector-icons/MaterialCommunityIcons';

import {modelStore} from '../../store';
import {L10nContext} from '../../utils';
import {ModelOrigin, type Model} from '../../utils/types';

import {isReady, labelFor, sizeLabel} from './library';
import {useSimpleColors} from './theme';

/** Lets another model on the phone answer the last question again. */
export const AnswerWith = observer(
  ({onPick}: {onPick: (model: Model) => void}) => {
    const c = useSimpleColors();
    const {answerWith: copy, common} = useContext(L10nContext);
    const [open, setOpen] = useState(false);
    const close = () => setOpen(false);
    const models = modelStore.availableModels.filter(
      model =>
        model.origin !== ModelOrigin.REMOTE &&
        model.id !== modelStore.activeModelId &&
        isReady(model),
    );
    if (models.length === 0) {
      return null;
    }
    // The same conditions under which activate() refuses to load a model.
    const disabled =
      modelStore.isGenerationBusy ||
      modelStore.isContextLoading ||
      modelStore.modelFolder.busy;
    const color = disabled ? c.muted : c.accent;

    return (
      <>
        <Pressable
          testID="answer-with"
          accessibilityRole="button"
          accessibilityState={{disabled}}
          disabled={disabled}
          onPress={() => setOpen(true)}
          style={styles.action}>
          <Icon name="refresh" size={18} color={color} />
          <Text style={[styles.label, {color}]}>{copy.action}</Text>
        </Pressable>
        {open && (
          <Modal transparent animationType="fade" onRequestClose={close}>
            <View style={styles.overlay}>
              <View
                accessibilityViewIsModal
                style={[styles.panel, {backgroundColor: c.surface}]}>
                <Text
                  accessibilityRole="header"
                  style={[styles.title, {color: c.text}]}>
                  {copy.title}
                </Text>
                <Text style={[styles.hint, {color: c.muted}]}>{copy.hint}</Text>
                <ScrollView style={styles.list}>
                  {models.map(model => (
                    <Pressable
                      key={model.id}
                      testID={`answer-with-${model.id}`}
                      accessibilityRole="button"
                      disabled={disabled}
                      onPress={() => {
                        close();
                        onPick(model);
                      }}
                      style={({pressed}) => [
                        styles.row,
                        pressed && {backgroundColor: c.raised},
                      ]}>
                      <Text style={[styles.name, {color: c.text}]}>
                        {labelFor(model)}
                      </Text>
                      <Text style={[styles.label, {color: c.muted}]}>
                        {sizeLabel(model.size)}
                      </Text>
                    </Pressable>
                  ))}
                </ScrollView>
                <Pressable
                  accessibilityRole="button"
                  onPress={close}
                  style={styles.cancel}>
                  <Text style={[styles.cancelText, {color: c.text}]}>
                    {common.cancel}
                  </Text>
                </Pressable>
              </View>
            </View>
          </Modal>
        )}
      </>
    );
  },
);

const styles = StyleSheet.create({
  action: {
    alignSelf: 'flex-start',
    minHeight: 48,
    flexDirection: 'row',
    gap: 4,
    alignItems: 'center',
  },
  label: {fontSize: 14, lineHeight: 21},
  overlay: {
    flex: 1,
    justifyContent: 'center',
    padding: 16,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
  },
  panel: {
    width: '100%',
    maxWidth: 560,
    maxHeight: '90%',
    alignSelf: 'center',
    borderRadius: 16,
    padding: 16,
    gap: 12,
  },
  title: {fontSize: 22, lineHeight: 28, fontWeight: '600'},
  hint: {fontSize: 15, lineHeight: 22},
  list: {flexGrow: 0, flexShrink: 1},
  row: {
    minHeight: 48,
    justifyContent: 'center',
    borderRadius: 12,
    paddingHorizontal: 8,
    paddingVertical: 8,
  },
  name: {fontSize: 17, lineHeight: 23},
  cancel: {
    alignSelf: 'flex-end',
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  cancelText: {fontSize: 16, fontWeight: '600'},
});
