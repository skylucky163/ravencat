import React, { useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Check, ChevronDown, ChevronUp, Square } from 'lucide-react-native';
import { AIAvatar } from '@shared/ui';
import { useTheme, useThemedStyles, type PresentationTheme } from '@shared/theme';
import { getAssistantDisplayName } from '../AssistantNickname';
import type { AIAssistantSummary } from '../domain/AssistantRepository';

const createStyles = (theme: PresentationTheme) => StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm, minHeight: 36 },
  label: { ...theme.typography.label, color: theme.colors.text.secondary },
  summary: { ...theme.typography.label, flex: 1, color: theme.colors.text.secondary, textAlign: 'right' },
  options: { marginTop: theme.spacing.sm },
  option: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.md, paddingVertical: theme.spacing.sm },
  checkbox: { width: 20, height: 20, borderRadius: theme.radius.sm, alignItems: 'center', justifyContent: 'center' },
  selected: { backgroundColor: theme.colors.brand.primary },
  disabled: { opacity: 0.5 },
  name: { ...theme.typography.bodySmall, flex: 1, color: theme.colors.text.primary },
});

export function AssistantMultiSelect({ assistants, selectedIds, disabled, label, collapsible = false, onToggle, children }: {
  assistants: readonly AIAssistantSummary[];
  selectedIds: readonly string[];
  disabled: boolean;
  label: string;
  collapsible?: boolean;
  onToggle(assistantId: string, checked: boolean): void;
  children?: React.ReactNode;
}) {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const [selectionExpanded, setSelectionExpanded] = useState(false);
  const expanded = !collapsible || selectionExpanded;
  const selected = new Set(selectedIds);
  const summary = assistants.filter(assistant => selected.has(assistant.id)).map(getAssistantDisplayName).join('、') || '未选择';
  const Chevron = expanded ? ChevronUp : ChevronDown;

  return <>
    {collapsible ? <TouchableOpacity style={styles.header} accessibilityRole="button"
      accessibilityLabel={`${label}：${summary}`} accessibilityState={{ expanded }}
      onPress={() => setSelectionExpanded(value => !value)} activeOpacity={0.7}>
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.summary} numberOfLines={1}>{summary}</Text>
      <Chevron size={16} color={theme.colors.icon.secondary} />
    </TouchableOpacity> : <Text style={styles.label}>{label}</Text>}
    {expanded && <>
      <View style={styles.options}>
        {assistants.map(assistant => {
          const checked = selected.has(assistant.id);
          const name = getAssistantDisplayName(assistant);
          return <TouchableOpacity key={assistant.id} accessibilityRole="checkbox"
            accessibilityLabel={name} accessibilityState={{ checked, disabled }}
            style={[styles.option, disabled && styles.disabled]}
            disabled={disabled} onPress={() => onToggle(assistant.id, !checked)} activeOpacity={0.7}>
            <AIAvatar name={name} avatarUrl={assistant.avatar} size="small" />
            <Text style={styles.name} numberOfLines={1}>{name}</Text>
            <View style={[styles.checkbox, checked && styles.selected]}>
              {checked ? <Check size={14} color={theme.colors.brand.onPrimary} />
                : <Square size={20} color={theme.colors.icon.secondary} />}
            </View>
          </TouchableOpacity>;
        })}
      </View>
      {children}
    </>}
  </>;
}
