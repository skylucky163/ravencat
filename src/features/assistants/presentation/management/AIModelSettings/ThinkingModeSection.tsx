/** 思考模式三态选择：固定思考模型禁用切换但保留原偏好，说明来自共享请求计划。 */
import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import {
  REASONING_EFFORTS, resolveThinkingPlan, type ReasoningEffort, type ThinkingFormat,
  type ThinkingMode, type ThinkingPolicy,
} from '@platform/ai';
import { useThemedStyles, type PresentationTheme } from '@shared/theme';
import { DropdownField } from '@shared/ui';
import { describeThinkingMode } from './modelSettingsHelpers';
import ReasoningEffortSection from './ReasoningEffortSection';

const modeOptions = [
  { value: 'default', label: '服务商默认' },
  { value: 'on', label: '开启' },
  { value: 'off', label: '关闭' },
] as const;

const formatOptions = [
  { value: '', label: '自动' },
  { value: 'thinking', label: '通用开关（thinking.type）' },
  { value: 'enable_thinking', label: '布尔开关（enable_thinking）' },
  { value: 'reasoning_effort', label: '仅强度（reasoning_effort）' },
  { value: 'reasoning', label: 'OpenRouter 格式（reasoning）' },
  { value: 'none', label: '不发送思考参数' },
] satisfies { value: ThinkingFormat | ''; label: string }[];

const sourceLabels = {
  official: '官方规则',
  metadata: '服务商模型列表',
  manual: '手动指定',
  inferred: '按接口与模型推断',
};

const createStyles = (theme: PresentationTheme) => StyleSheet.create({
  section: { padding: theme.spacing.lg, borderBottomWidth: 1, borderBottomColor: theme.colors.border.light },
  description: { fontSize: 13, lineHeight: 19, marginTop: theme.spacing.sm, color: theme.colors.text.secondary },
});

export default function ThinkingModeSection({
  baseURL, model, thinkingMode, reasoningEffort, thinkingPolicy, policyReady, policyBusy, sharedConnection,
  onModeChange, onEffortChange, onFormatChange,
}: {
  baseURL: string; model: string; thinkingMode: ThinkingMode; reasoningEffort: ReasoningEffort;
  thinkingPolicy?: ThinkingPolicy; policyReady: boolean; policyBusy: boolean; sharedConnection: boolean;
  onModeChange(value: ThinkingMode): void;
  onEffortChange(value: ReasoningEffort): void;
  onFormatChange(value: ThinkingFormat | null): void;
}) {
  const styles = useThemedStyles(createStyles);
  // 强度还会影响开关参数，两个区域共享拖动预览，只有手势结束才更新表单。
  const [preview, setPreview] = useState<number | null>(null);
  const selected = preview === null ? reasoningEffort : REASONING_EFFORTS[preview];
  const plan = resolveThinkingPlan({ baseURL, model, thinkingMode, reasoningEffort: selected, thinkingPolicy });
  const parameters = Object.entries(plan.parameters).map(([name, value]) => `${name}=${JSON.stringify(value)}`).join(' · ');
  const scope = sharedConnection
    ? '同一服务下使用相同 Key 和模型的角色共享此格式。'
    : '仅对本角色当前直填连接和模型生效，更换地址或 Key 后重置。';
  return (
    <>
      <View style={styles.section}>
        <DropdownField
          label="思考模式"
          value={plan.alwaysOn ? 'on' : thinkingMode}
          options={modeOptions}
          disabled={plan.alwaysOn}
          onChange={(next) => onModeChange(next as ThinkingMode)}
        />
        <Text style={styles.description}>{describeThinkingMode(plan, thinkingMode)}</Text>
      </View>
      <ReasoningEffortSection
        model={model} plan={plan} selected={selected}
        onPreview={setPreview}
        onComplete={(next) => { setPreview(null); onEffortChange(REASONING_EFFORTS[next]); }}
      />
      <View style={styles.section}>
        <DropdownField
          label="思考参数格式"
          value={plan.canOverride ? thinkingPolicy?.format ?? '' : ''}
          options={formatOptions}
          disabled={!plan.canOverride || !policyReady || policyBusy}
          onChange={(next) => onFormatChange(next ? next as ThinkingFormat : null)}
        />
        <Text style={styles.description}>
          {policyBusy ? '正在更新思考参数格式…'
            : !policyReady ? '请先完整填写地址、Key 和模型，离开输入框后保存。'
            : !plan.canOverride ? '此接口不支持手动更改参数格式。'
            : scope}
        </Text>
        {!!model && (
          <Text style={styles.description}>
            {sourceLabels[plan.policySource]} · {parameters || '不发送思考参数'}
          </Text>
        )}
      </View>
    </>
  );
}
