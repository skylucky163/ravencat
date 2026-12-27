/** 单列竖向数字滚轮：调用方持有受控数值，组件负责吸附、格式化与读屏增减。 */
import React, { useEffect, useMemo, useRef } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import {
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useThemedStyles } from '@shared/theme';
import type { PresentationTheme } from '@shared/theme';

const ITEM_HEIGHT = 44;
const VISIBLE_ITEMS = 3;

export interface WheelPickerProps {
  /** 调用方保证 min <= max、step > 0，value 在范围内按 step 对齐。 */
  min: number;
  max: number;
  step?: number;
  value: number;
  onChange: (value: number) => void;
  accessibilityLabel: string;
  /** 显示文案与读屏文本，默认 String(value)。 */
  formatValue?: (value: number) => string;
  style?: StyleProp<ViewStyle>;
}

export default function WheelPicker({
  min,
  max,
  step = 1,
  value,
  onChange,
  accessibilityLabel,
  formatValue = String,
  style,
}: WheelPickerProps) {
  const styles = useThemedStyles(createStyles);
  const ref = useRef<ScrollView>(null);
  // 用户滚动产生的值不回写滚动位置，避免抬手瞬间打断原生惯性。
  const scrollReportedRef = useRef<number | null>(null);
  const count = Math.floor((max - min) / step) + 1;
  const index = Math.round((value - min) / step);
  const values = useMemo(
    () => Array.from({ length: count }, (_, itemIndex) => Number((min + itemIndex * step).toPrecision(12))),
    [count, min, step]
  );
  useEffect(() => {
    if (scrollReportedRef.current === value) {
      scrollReportedRef.current = null;
      return;
    }
    scrollReportedRef.current = null;
    ref.current?.scrollTo({ y: index * ITEM_HEIGHT, animated: false });
  }, [index, value]);
  // 只在滚动完全稳定后回传，避免惯性中途触发父级重渲染造成掉帧；偏移未对齐时补一次吸附。
  const selectFromOffset = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const offsetY = event.nativeEvent.contentOffset.y;
    const nextIndex = Math.max(0, Math.min(count - 1, Math.round(offsetY / ITEM_HEIGHT)));
    const targetY = nextIndex * ITEM_HEIGHT;
    if (Math.abs(offsetY - targetY) > 0.5) {
      ref.current?.scrollTo({ y: targetY, animated: true });
    }
    if (nextIndex !== index) {
      scrollReportedRef.current = values[nextIndex];
      onChange(values[nextIndex]);
    }
  };
  const stepBy = (delta: number) => {
    const nextIndex = Math.max(0, Math.min(count - 1, index + delta));
    if (nextIndex !== index) onChange(values[nextIndex]);
  };
  return (
    <View
      style={[styles.wheelColumn, style]}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={{ min, max, now: value, text: formatValue(value) }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(event) => stepBy(event.nativeEvent.actionName === 'increment' ? 1 : -1)}
    >
      <ScrollView
        ref={ref}
        showsVerticalScrollIndicator={false}
        overScrollMode="never"
        snapToInterval={ITEM_HEIGHT}
        decelerationRate="fast"
        contentContainerStyle={styles.wheelContent}
        onMomentumScrollEnd={selectFromOffset}
      >
        {values.map((item, itemIndex) => (
          <View key={itemIndex} style={styles.wheelItem}>
            <Text style={[styles.wheelText, itemIndex === index ? styles.wheelTextSelected : null]}>
              {formatValue(item)}
            </Text>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

const createStyles = (theme: PresentationTheme) => StyleSheet.create({
  wheelColumn: { width: 64, height: ITEM_HEIGHT * VISIBLE_ITEMS, overflow: 'hidden' },
  wheelContent: { paddingVertical: ITEM_HEIGHT },
  wheelItem: { height: ITEM_HEIGHT, alignItems: 'center', justifyContent: 'center' },
  wheelText: { fontSize: 18, color: theme.colors.text.tertiary },
  wheelTextSelected: { fontSize: 22, fontWeight: '700', color: theme.colors.brand.primary },
});
