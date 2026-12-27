import React from 'react';
import { useThemedStyles } from '@shared/theme';
import { DropdownField, NumberField } from '@shared/ui';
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
  return (
    <NumberField style={[styles.section, styles.sectionLightBorder]} label="Max Tokens"
      hint="留空使用服务商默认值" placeholder="默认" value={value} onChangeText={onChangeText}
      onBlur={onBlur} error={error} maxLength={5} />
  );
}
