import React from 'react';
import { StyleSheet, Text, TouchableOpacity } from 'react-native';
import { ThemedSurface, useThemedStyles, type PresentationTheme } from '@shared/theme';

export function SegmentedTabs<Value extends string>({ options, value, onChange }: {
  options: readonly { value: Value; label: string }[];
  value: Value;
  onChange: (value: Value) => void;
}) {
  const styles = useThemedStyles(createStyles);
  return <ThemedSurface variant="card" style={styles.container}>
    {options.map(option => {
      const selected = value === option.value;
      return <TouchableOpacity key={option.value} style={[styles.button, selected && styles.active]}
        accessibilityRole="tab" accessibilityState={{ selected }} onPress={() => onChange(option.value)}>
        <Text style={[styles.label, selected && styles.activeLabel]}>{option.label}</Text>
      </TouchableOpacity>;
    })}
  </ThemedSurface>;
}

const createStyles = (theme: PresentationTheme) => StyleSheet.create({
  container: { flexDirection: 'row', marginHorizontal: theme.spacing.lg, marginVertical: 12, padding: 6, borderRadius: theme.radius.lg, gap: 8 },
  button: { flex: 1, paddingVertical: 8, paddingHorizontal: 12, borderRadius: theme.radius.md, backgroundColor: theme.colors.surface.muted, alignItems: 'center' },
  active: { backgroundColor: theme.colors.text.primary },
  label: { fontSize: 14, color: theme.colors.text.secondary, fontWeight: '500' },
  activeLabel: { color: theme.colors.text.inverse },
});
