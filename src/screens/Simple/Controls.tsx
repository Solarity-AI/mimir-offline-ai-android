import React from 'react';
import {Pressable, StyleSheet} from 'react-native';
import Icon from 'react-native-vector-icons/MaterialCommunityIcons';
import BrandMark from '../../../scripts/app-icon/foreground-light.svg';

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

const styles = StyleSheet.create({
  action: {
    width: 48,
    minHeight: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {opacity: 0.7},
});
