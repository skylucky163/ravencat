import React, { useState } from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { useThemedStyles, type PresentationTheme } from '@shared/theme';
import AppTextInput from './AppTextInput';

interface NumberFieldProps {
  label: string;
  hint?: string;
  value: string;
  onChangeText(value: string): void;
  onBlur?(): void;
  placeholder?: string;
  error?: string;
  decimal?: boolean;
  maxLength?: number;
  style?: StyleProp<ViewStyle>;
}

const createStyles = (theme: PresentationTheme) => StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.md },
  copy: { flex: 1, minWidth: 0, gap: theme.spacing.xs },
  label: { color: theme.colors.text.primary, fontSize: 16, fontWeight: '600' },
  hint: { color: theme.colors.text.secondary, fontSize: 13, lineHeight: 18 },
  error: { color: theme.colors.feedback.error, fontSize: 13, lineHeight: 18, marginTop: theme.spacing.xs },
  input: {
    width: 88,
    minHeight: 44,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: 'transparent',
    backgroundColor: theme.colors.surface.input,
    paddingHorizontal: theme.spacing.sm,
    paddingVertical: theme.spacing.sm,
    color: theme.colors.text.primary,
    fontSize: 16,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
  },
  focused: { borderColor: theme.colors.brand.primary },
  invalid: { borderColor: theme.colors.feedback.error },
});

export default function NumberField({ label, hint, value, onChangeText, onBlur, placeholder,
  error, decimal, maxLength, style }: NumberFieldProps) {
  const styles = useThemedStyles(createStyles);
  const [focused, setFocused] = useState(false);
  return (
    <View style={style}>
      <View style={styles.row}>
        <View style={styles.copy}>
          <Text style={styles.label}>{label}</Text>
          {hint ? <Text style={styles.hint}>{hint}</Text> : null}
        </View>
        <AppTextInput
          accessibilityLabel={label}
          style={[styles.input, focused && styles.focused, !!error && styles.invalid]}
          value={value}
          onChangeText={onChangeText}
          onFocus={() => setFocused(true)}
          onBlur={() => { setFocused(false); onBlur?.(); }}
          placeholder={placeholder}
          keyboardType={decimal ? 'decimal-pad' : 'number-pad'}
          maxLength={maxLength}
          selectTextOnFocus
          returnKeyType="done"
          submitBehavior="blurAndSubmit"
        />
      </View>
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    </View>
  );
}
