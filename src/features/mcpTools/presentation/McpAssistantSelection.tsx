import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { AssistantMultiSelect, type AIAssistantSummary } from '@features/assistants';
import { useThemedStyles, type PresentationTheme } from '@shared/theme';

const createStyles = (theme: PresentationTheme) => StyleSheet.create({
  container: { paddingVertical: theme.spacing.sm },
  hint: { ...theme.typography.caption, color: theme.colors.text.tertiary, marginTop: theme.spacing.sm },
});

export default function McpAssistantSelection({ assistants, selectedIds, disabled, required = false, collapsible = false, onToggle }: {
  assistants: readonly AIAssistantSummary[];
  selectedIds: readonly string[];
  disabled: boolean;
  required?: boolean;
  collapsible?: boolean;
  onToggle(assistantId: string, enabled: boolean): void;
}) {
  const styles = useThemedStyles(createStyles);
  const requirement = required ? '（必选）' : '';
  const label = collapsible ? `生效 AI${requirement}` : required ? '生效 AI（必选，可多选）' : '生效 AI（可多选）';
  return <View style={styles.container}>
    <AssistantMultiSelect label={label} assistants={assistants} selectedIds={selectedIds} disabled={disabled}
      collapsible={collapsible} onToggle={onToggle}>
      <Text style={styles.hint}>
        {assistants.length === 0 ? '暂无 AI，请先添加 AI 助手。'
          : selectedIds.length === 0 ? (required ? '请至少选择一位 AI 后测试连接。' : '未选择生效对象，任何 AI 都不会注入此服务。')
            : '仅所选 AI 可注入并使用此服务。'}
      </Text>
    </AssistantMultiSelect>
  </View>;
}
