import React, {useContext} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';

import {L10nContext} from '../../utils';
import {t} from '../../locales';
import {MODEL_KINDS, type ModelKind} from '../../utils/modelKinds';
import {Action, styles} from './Layout';
import {toggleKind} from './modelSections';
import {useSimpleColors} from './theme';

type Props = {
  chosen: readonly ModelKind[];
  onChange: (kinds: ModelKind[]) => void;
  /** No model is left: say so and offer the way back. */
  empty: boolean;
};

export function KindFilter({chosen, onChange, empty}: Props) {
  const c = useSimpleColors();
  const {kinds, kindFilter: copy} = useContext(L10nContext).models;
  return (
    <View style={sheet.group}>
      <View style={sheet.chips}>
        {MODEL_KINDS.map(kind => {
          const checked = chosen.includes(kind);
          const label = kind === 'text' ? copy.textOnly : kinds[kind];
          return (
            <Pressable
              key={kind}
              testID={'kind-chip-' + kind}
              accessibilityRole="checkbox"
              accessibilityState={{checked}}
              accessibilityLabel={t(copy.label, {kind: label})}
              onPress={() => onChange(toggleKind(chosen, kind))}
              style={({pressed}) => [
                styles.button,
                sheet.chip,
                checked
                  ? {backgroundColor: c.accent, borderColor: c.accent}
                  : {borderColor: c.border},
                pressed && styles.pressed,
              ]}>
              <Text
                style={[styles.action, {color: checked ? c.onAccent : c.text}]}>
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {empty && chosen.length > 0 && (
        <>
          <Text
            accessibilityLiveRegion="polite"
            style={[styles.meta, {color: c.text}]}>
            {copy.noMatches}
          </Text>
          <Action
            label={copy.clear}
            testID="kind-filter-clear"
            onPress={() => onChange([])}
          />
        </>
      )}
    </View>
  );
}

const sheet = StyleSheet.create({
  group: {gap: 8},
  chips: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  chip: {minWidth: 48, borderWidth: 1},
});
