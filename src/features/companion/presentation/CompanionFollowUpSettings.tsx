/** 用户拥有续轮总开关、跟进间隔与连续沉默上限；AI 只能提前结束本次跟进，不能修改这里的偏好。 */
import React, { useMemo } from 'react';
import { View } from 'react-native';
import { ThemedSurface, useThemedStyles } from '@shared/theme';
import { NumberField, ToggleField } from '@shared/ui';
import type { DraftCommit } from '@shared/ui/AutoSaveDraftEditor';
import { useAutoSaveDraft } from '@shared/ui/useAutoSaveDraft';
import {
  isFollowUpMaxSilentCount,
  DEFAULT_STOP_FOLLOW_UP_ON_MANUAL_MESSAGE,
  MAX_FOLLOW_UP_MAX_SILENT_COUNT,
  MIN_FOLLOW_UP_MAX_SILENT_COUNT,
  type CompanionSettings,
} from '../domain/CompanionSettings';
import { isFollowUpInterval } from '../domain/AIScheduleTiming';
import { createStyles } from './CompanionSettingsShared.styles';

type FollowUpDraft = {
  followUpEnabled: boolean;
  stopFollowUpOnManualMessage: boolean;
  followUpIntervalMinutes: string;
  followUpMaxSilentCount: string;
};
type FollowUpPatch = Partial<Pick<CompanionSettings, keyof FollowUpDraft>>;

const INTERVAL_RANGE = '2–43200 分钟';
const SILENCE_RANGE = `${MIN_FOLLOW_UP_MAX_SILENT_COUNT}–${MAX_FOLLOW_UP_MAX_SILENT_COUNT} 次`;

function parseFollowUpDraft(draft: FollowUpDraft, changed: (keyof FollowUpDraft)[]): DraftCommit<FollowUpDraft, FollowUpPatch> {
  const result: DraftCommit<FollowUpDraft, FollowUpPatch> = { patch: {}, accepted: [], errors: {} };
  for (const key of changed) {
    if (key === 'followUpEnabled' || key === 'stopFollowUpOnManualMessage') {
      result.patch[key] = draft[key];
      result.accepted.push(key);
      continue;
    }
    const text = draft[key].trim();
    const value = /^\d+$/.test(text) ? Number(text) : NaN;
    const interval = key === 'followUpIntervalMinutes';
    if (interval ? isFollowUpInterval(value) : isFollowUpMaxSilentCount(value)) {
      result.patch[key] = value;
      result.accepted.push(key);
    } else {
      result.errors[key] = `请输入 ${interval ? INTERVAL_RANGE : SILENCE_RANGE}之间的整数。`;
    }
  }
  return result;
}

export function useCompanionFollowUpDraft(settings: CompanionSettings | null, save: (patch: FollowUpPatch) => Promise<void>) {
  const initial = useMemo(() => ({
    followUpEnabled: settings?.followUpEnabled ?? false,
    stopFollowUpOnManualMessage: settings?.stopFollowUpOnManualMessage ?? DEFAULT_STOP_FOLLOW_UP_ON_MANUAL_MESSAGE,
    followUpIntervalMinutes: settings ? String(settings.followUpIntervalMinutes) : '',
    followUpMaxSilentCount: settings ? String(settings.followUpMaxSilentCount) : '',
  }), [settings]);
  return useAutoSaveDraft({ initial, parse: parseFollowUpDraft, save, enabled: settings !== null });
}

export function CompanionFollowUpSettings({ draft, errors, change, commit }: ReturnType<typeof useCompanionFollowUpDraft>) {
  const styles = useThemedStyles(createStyles);
  return (
    <ThemedSurface variant="card" style={styles.card}>
      <View style={styles.cardContent}>
        <ToggleField label="未回复时继续跟进" hint="AI 日程或思念引擎开启任一项时，主动发出的私聊可以继续跟进。"
          value={draft.followUpEnabled} onValueChange={value => change({ followUpEnabled: value }, true)} />
        <ToggleField label="发消息就停止跟进"
          hint="仅用于手动召唤模式。开启后，发一句「好的」就会结束本次跟进。关闭后，AI 按原计划跟进，直到它回复你的新消息，或你带着新消息点召唤。"
          value={draft.stopFollowUpOnManualMessage}
          onValueChange={value => change({ stopFollowUpOnManualMessage: value }, true)} />
        <NumberField style={styles.settingField} label="跟进间隔（分钟）"
          hint={`${INTERVAL_RANGE}。从每轮结束后计算，AI 可提前结束本次跟进。`}
          value={draft.followUpIntervalMinutes} error={errors.followUpIntervalMinutes}
          onChangeText={value => change({ followUpIntervalMinutes: value })} onBlur={() => void commit()} />
        <NumberField style={styles.settingField} label="连续沉默后结束跟进（次）"
          hint={`${SILENCE_RANGE}。主动静默或只有思考时计一次。发出私聊或成功使用工具会清零，失败和中断不计。`}
          value={draft.followUpMaxSilentCount} error={errors.followUpMaxSilentCount}
          onChangeText={value => change({ followUpMaxSilentCount: value })} onBlur={() => void commit()} />
      </View>
    </ThemedSurface>
  );
}
