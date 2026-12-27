/** 六档表达用户偏好，页面展示请求要发送的档位。 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { REASONING_EFFORTS, REASONING_EFFORT_LABELS, type ReasoningEffort } from '@platform/ai';
import { useThemedStyles, type PresentationTheme } from '@shared/theme';
import { Slider } from '@shared/ui';
import { describeReasoningEffort, type ThinkingPlan } from './modelSettingsHelpers';

const createStyles = (theme: PresentationTheme) => StyleSheet.create({
  section: { padding: theme.spacing.lg, borderBottomWidth: 1, borderBottomColor: theme.colors.border.light },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: theme.spacing.sm },
  label: { fontSize: 16, fontWeight: '600', color: theme.colors.text.primary },
  value: { flexShrink: 1, textAlign: 'right', fontSize: 16, fontWeight: '600', color: theme.colors.brand.primary },
  description: { fontSize: 13, lineHeight: 19, marginTop: theme.spacing.sm, color: theme.colors.text.secondary },
  // 首尾刻度中心对齐滑杆端点，长标签向下换行。
  ticks: { flexDirection: 'row', marginHorizontal: 12, justifyContent: 'space-between' },
  tick: { width: 36, marginHorizontal: -18, fontSize: 11, lineHeight: 15, textAlign: 'center', color: theme.colors.text.secondary },
  selected: { color: theme.colors.brand.primary, fontWeight: '600' },
});

export default function ReasoningEffortSection({ model, plan, selected, onPreview, onComplete }: {
  model: string; plan: ThinkingPlan; selected: ReasoningEffort;
  onPreview(index: number): void;
  onComplete(index: number): void;
}) {
  const styles = useThemedStyles(createStyles);
  const supported = plan.effortOptions.length > 1;
  const displayed = supported ? selected : 'auto';
  const disabled = plan.thinkingDisabled === true;
  const label = REASONING_EFFORT_LABELS[displayed];
  const description = describeReasoningEffort(plan, selected, model);

  return (
    <View style={styles.section}>
      <View style={styles.header}>
        <Text style={styles.label}>思考强度</Text>
        <Text style={styles.value}>{label}</Text>
      </View>
      <Text style={styles.description}>{description}</Text>
      <Slider value={REASONING_EFFORTS.indexOf(displayed)} min={0} max={REASONING_EFFORTS.length - 1} step={1}
        onValueChange={onPreview}
        onSlidingComplete={onComplete}
        disabled={disabled || !supported} showStepMarkers
        accessibilityLabel="思考强度"
        accessibilityValueText={`${label}，${description}`}
      />
      <View style={styles.ticks}>
        {REASONING_EFFORTS.map((effort) => (
          <Text key={effort} style={[styles.tick, displayed === effort && styles.selected]}>
            {effort === 'auto' ? '服务商\n默认' : REASONING_EFFORT_LABELS[effort]}
          </Text>
        ))}
      </View>
    </View>
  );
}
