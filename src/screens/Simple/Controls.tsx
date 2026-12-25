import React, {useContext} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import Icon from 'react-native-vector-icons/MaterialCommunityIcons';
import BrandMark from '../../../scripts/app-icon/foreground-light.svg';
import {L10nContext} from '../../utils';

import {useSimpleColors} from './theme';

export function MimirMark({size}: {size: number}) {
  // Crop the adaptive icon's system mask margin for use inside a screen.
  return (
    <BrandMark
      width={size}
      height={size}
      viewBox="15 15 82 82"
      accessible={false}
    />
  );
}

export function IconAction({
  name,
  label,
  onPress,
  filled = false,
  disabled = false,
  testID,
}: {
  name: string;
  label: string;
  onPress: () => void;
  filled?: boolean;
  disabled?: boolean;
  testID?: string;
}) {
  const c = useSimpleColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{disabled}}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={({pressed}) => [
        styles.action,
        filled && {backgroundColor: disabled ? c.raised : c.accent},
        pressed && styles.pressed,
      ]}>
      <Icon
        name={name}
        size={23}
        color={disabled ? c.muted : filled ? c.onAccent : c.text}
      />
    </Pressable>
  );
}

/** Saved data could not be read: says so and offers to read it again. */
export function ReadFailure({
  text,
  onRetry,
  testID,
}: {
  text: string;
  onRetry: () => void;
  testID?: string;
}) {
  const c = useSimpleColors();
  const action = useContext(L10nContext).chat.tryAgain;
  return (
    <View testID={testID} style={styles.failure}>
      <Text
        accessibilityLiveRegion="polite"
        style={[styles.failureText, {color: c.text}]}>
        {text}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={action}
        onPress={onRetry}
        style={({pressed}) => [styles.retry, pressed && styles.pressed]}>
        <Icon name="refresh" size={18} color={c.accent} />
        <Text style={[styles.failureText, {color: c.accent}]}>{action}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  action: {
    width: 48,
    minHeight: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  failure: {paddingHorizontal: 4, paddingVertical: 12},
  failureText: {fontSize: 15, lineHeight: 22},
  retry: {
    alignSelf: 'flex-start',
    minHeight: 48,
    flexDirection: 'row',
    gap: 4,
    alignItems: 'center',
  },
  pressed: {opacity: 0.7},
});
