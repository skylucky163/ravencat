import React from 'react';
import { View, Text } from 'react-native';
import { useTheme, useThemedStyles } from '@shared/theme';
import { AppTextInput, DropdownField } from '@shared/ui';
import type { MaxTokensField } from '@platform/ai';
import { createModelSettingsStyles } from './styles';

const fieldOptions = [
  { value: '', label: '自动（按接口地址）' },
  { value: 'max_tokens', label: 'max_tokens' },
  { value: 'max_completion_tokens', label: 'max_completion_tokens' },
] as const;

export function MaxTokensFieldPicker({ value, onChange }: {
  value: MaxTokensField | null;
  onChange(value: MaxTokensField | null): void;
}) {
  return <DropdownField label="输出上限字段" value={value ?? ''} options={fieldOptions}
    onChange={(field) => onChange(field ? field as MaxTokensField : null)} />;
}

interface MaxTokensSectionProps {
  value: string;
  onChangeText: (text: string) => void;
  onBlur?: () => void;
  error?: string;
}

export default function MaxTokensSection({ value, onChangeText, onBlur, error }: MaxTokensSectionProps) {
  const styles = useThemedStyles(createModelSettingsStyles);
  const theme = useTheme();

  return (
    <View style={[styles.section, styles.sectionLightBorder]}>
      <View style={styles.modelSectionHeader}>
        <Text style={styles.sectionLabel}>Max Tokens</Text>
        <AppTextInput
          accessibilityLabel="Max Tokens"
          style={[styles.paramInput, error && { borderColor: theme.colors.feedback.error }]}
          value={value}
          onChangeText={onChangeText}
          onBlur={onBlur}
          keyboardType="number-pad"
          returnKeyType="done"
          submitBehavior="blurAndSubmit"
          maxLength={5}
        />
      </View>
      {error ? <Text accessibilityRole="alert" style={{ color: theme.colors.feedback.error, fontSize: 13, marginBottom: theme.spacing.sm }}>{error}</Text> : null}
      <Text style={styles.paramDescription}>留空使用服务商默认值。</Text>
    </View>
  );
}
