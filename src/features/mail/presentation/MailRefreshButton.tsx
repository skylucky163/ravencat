import React from 'react';
import { Pressable } from 'react-native';
import { RefreshCw } from 'lucide-react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useTheme, useThemedStyles } from '@shared/theme';
import { createMailStyles } from './MailScreen.styles';

export function MailRefreshButton({ accessibilityLabel, onPress }: {
  accessibilityLabel: string;
  onPress(): void;
}) {
  const theme = useTheme();
  const styles = useThemedStyles(createMailStyles);
  const rotation = useSharedValue(0);
  const iconStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${rotation.value}deg` }] }));

  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} style={styles.headerAction} onPress={() => {
      rotation.value = 0;
      rotation.value = withTiming(360, { duration: 450, easing: Easing.inOut(Easing.cubic) });
      onPress();
    }}>
      <Animated.View style={iconStyle}>
        <RefreshCw size={19} color={theme.colors.icon.primary} />
      </Animated.View>
    </Pressable>
  );
}
