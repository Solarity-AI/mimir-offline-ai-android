import React, {useContext} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {observer} from 'mobx-react';

import {t} from '../../locales';
import {LOCAL_HISTORY_SHARE} from '../../services/context';
import {modelStore} from '../../store';
import {L10nContext} from '../../utils';
import type {CompletionResultSnapshot} from '../../utils/completionTypes';
import type {MessageType} from '../../utils/types';

import {useSimpleColors} from './theme';

/** Tokens of the chat at its newest measured answer. Newest message first. */
function usedTokens(messages: MessageType.Any[]): number | undefined {
  for (const {metadata} of messages) {
    const result = metadata?.completionResult as
      CompletionResultSnapshot | undefined;
    if (result?.used && !result.isRemote) {
      return result.used;
    }
  }
}

/**
 * How full the model's context window is. The mark shows where older messages
 * start to be shortened for the model.
 */
export const ContextBar = observer(
  ({messages}: {messages: MessageType.Any[]}) => {
    const c = useSimpleColors();
    const {contextBar: copy} = useContext(L10nContext);
    const size =
      modelStore.activeModelCaps.effectiveContextLength ??
      modelStore.contextInitParams.n_ctx;
    const used = usedTokens(messages);
    if (!used || !(size > 0)) {
      return null;
    }
    const share = Math.min(1, used / size);
    const percent = Math.round(share * 100);
    return (
      <View style={styles.column}>
        <View
          testID="context-bar"
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={copy.label}
          accessibilityValue={{
            min: 0,
            max: 100,
            now: percent,
            text: t(copy.used, {percent}),
          }}
          style={[styles.track, {backgroundColor: c.raised}]}>
          <View
            testID="context-bar-fill"
            style={[
              styles.fill,
              {width: `${percent}%`, backgroundColor: c.accent},
            ]}
          />
          <View style={[styles.mark, {backgroundColor: c.text}]} />
        </View>
        {share >= LOCAL_HISTORY_SHARE && (
          <Text
            testID="context-bar-hint"
            style={[styles.hint, {color: c.muted}]}>
            {copy.hint}
          </Text>
        )}
      </View>
    );
  },
);

const styles = StyleSheet.create({
  column: {
    width: '100%',
    maxWidth: 760,
    alignSelf: 'center',
    paddingHorizontal: 16,
    paddingTop: 4,
  },
  track: {height: 4, borderRadius: 2, overflow: 'hidden'},
  fill: {height: '100%'},
  mark: {
    position: 'absolute',
    left: `${LOCAL_HISTORY_SHARE * 100}%`,
    width: 2,
    height: '100%',
  },
  hint: {fontSize: 14, lineHeight: 21, paddingTop: 4},
});
