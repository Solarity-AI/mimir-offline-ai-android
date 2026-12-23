import React, {useContext} from 'react';
import {StyleSheet, Text, View} from 'react-native';

import {L10nContext} from '../../utils';
import type {ModelBadge} from '../../utils/modelKinds';
import {useSimpleColors} from './theme';

/** What a model takes in and can do. The card's label names the same words. */
export function KindBadges({badges}: {badges: readonly ModelBadge[]}) {
  const c = useSimpleColors();
  const labels = useContext(L10nContext).models.kinds;
  return (
    <View style={sheet.row}>
      {badges.map(badge => (
        <Text
          key={badge}
          testID={'kind-badge-' + badge}
          style={[sheet.badge, {color: c.text, backgroundColor: c.raised}]}>
          {labels[badge]}
        </Text>
      ))}
    </View>
  );
}

const sheet = StyleSheet.create({
  row: {flexDirection: 'row', flexWrap: 'wrap', gap: 4},
  badge: {
    fontSize: 14,
    lineHeight: 20,
    borderRadius: 10,
    overflow: 'hidden',
    paddingHorizontal: 8,
  },
});
