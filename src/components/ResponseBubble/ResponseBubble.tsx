import React, {useState, useRef} from 'react';
import {
  View,
  TouchableOpacity,
  Animated,
  Easing,
  LayoutAnimation,
  Platform,
  UIManager,
} from 'react-native';

import LinearGradient from 'react-native-linear-gradient';
import {MaskedView} from '../libraryViews';
import {createStyles} from './styles';

// Enable LayoutAnimation for Android
if (
  Platform.OS === 'android' &&
  UIManager.setLayoutAnimationEnabledExperimental
) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

enum BubbleState {
  PARTIAL = 'partial',
  EXPANDED = 'expanded',
}

interface ResponseBubbleProps {
  children?: React.ReactNode;
}

export const ResponseBubble: React.FC<ResponseBubbleProps> = ({children}) => {
  const styles = createStyles();

  const [bubbleState, setBubbleState] = useState<BubbleState>(
    BubbleState.EXPANDED,
  );

  // We don't need to track animation state anymore

  const chevronRotation = useRef(new Animated.Value(0)).current;

  // Toggle between partial and expanded states
  const toggleState = () => {
    // Configure layout animation
    LayoutAnimation.configureNext({
      duration: 300,
      create: {
        type: LayoutAnimation.Types.easeInEaseOut,
        property: LayoutAnimation.Properties.opacity,
      },
      update: {
        type: LayoutAnimation.Types.spring,
        springDamping: 0.85,
      },
    });

    // Update state
    if (bubbleState === BubbleState.PARTIAL) {
      setBubbleState(BubbleState.EXPANDED);
      animateChevron(180);
    } else {
      setBubbleState(BubbleState.PARTIAL);
      animateChevron(0);
    }
  };

  // Animate chevron rotation
  const animateChevron = (toValue: number) => {
    Animated.timing(chevronRotation, {
      toValue,
      duration: 300,
      easing: Easing.bezier(0.2, 0, 0.2, 1),
      useNativeDriver: true,
    }).start();
  };

  // Chevron rotation interpolation
  const chevronRotationDeg = chevronRotation.interpolate({
    inputRange: [0, 180],
    outputRange: ['0deg', '180deg'],
  });

  const containerStyle = [
    styles.container,
    bubbleState === BubbleState.PARTIAL && styles.partialContainer,
    bubbleState === BubbleState.EXPANDED && styles.expandedContainer,
  ];

  const isPartial = bubbleState === BubbleState.PARTIAL;

  return (
    <TouchableOpacity
      style={styles.shadowContainer}
      activeOpacity={0.9}
      onPress={toggleState}>
      <View style={containerStyle}>
        {/* Content */}
        {isPartial ? (
          // Use MaskedView for partial state
          <MaskedView
            testID="masked-view"
            style={styles.maskedContentContainer}
            maskElement={
              <View style={styles.maskElementContainer}>
                <LinearGradient
                  style={styles.maskGradient}
                  colors={['transparent', 'black']}
                  pointerEvents="none"
                />
                <View style={styles.maskSolid} />
              </View>
            }>
            {/* The actual content that will be masked */}
            <View style={styles.contentContainer}>{children}</View>
          </MaskedView>
        ) : (
          // Full content view for expanded state
          <View style={styles.contentContainer}>{children}</View>
        )}

        {/* Expand/Collapse indicator */}
        <View style={styles.indicatorContainer}>
          <Animated.View
            style={[
              styles.chevronContainer,
              {
                transform: [{rotate: chevronRotationDeg}],
              },
            ]}>
            <View style={styles.chevronIndicator} />
          </Animated.View>
        </View>
      </View>
    </TouchableOpacity>
  );
};

export default ResponseBubble;
