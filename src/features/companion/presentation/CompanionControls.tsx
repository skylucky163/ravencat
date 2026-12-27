/** 提供日程与主动联系设置的勿扰时间滚轮。 */

import { useThemedStyles } from '@shared/theme';
import type { PresentationTheme } from '@shared/theme';
import { WheelPicker } from '@shared/ui';
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

const padTwo = (value: number) => String(value).padStart(2, '0');

export function QuietHoursWheel({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
}) {
  const styles = useThemedStyles(createStyles);
  const hour = Math.floor(value / 60);
  const minute = value % 60;
  return (
    <View style={styles.timeGroup}>
      <Text style={styles.timeLabel}>{label}</Text>
      <View style={styles.wheelRow}>
        <WheelPicker
          accessibilityLabel={`${label}小时`}
          min={0}
          max={23}
          value={hour}
          formatValue={padTwo}
          onChange={(nextHour) => onChange(nextHour * 60 + minute)}
        />
        <Text style={styles.timeSeparator}>:</Text>
        <WheelPicker
          accessibilityLabel={`${label}分钟`}
          min={0}
          max={59}
          value={minute}
          formatValue={padTwo}
          onChange={(nextMinute) => onChange(hour * 60 + nextMinute)}
        />
      </View>
    </View>
  );
}

const createStyles = (theme: PresentationTheme) => StyleSheet.create({
  timeGroup: { flex: 1, alignItems: 'center' },
  timeLabel: { marginBottom: theme.spacing.xs, fontSize: 14, color: theme.colors.text.secondary },
  wheelRow: { flexDirection: 'row', alignItems: 'center' },
  timeSeparator: { marginHorizontal: 2, fontSize: 22, fontWeight: '700', color: theme.colors.text.primary },
});
