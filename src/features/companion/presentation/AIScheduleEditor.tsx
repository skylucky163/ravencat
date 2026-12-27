/** 只修改未来的真实安排。重复日程的远期期次是预览，修改作用于下一期及后续系列。 */
import React, { useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { Button, InputField } from '@shared/ui';
import { useTheme, useThemedStyles } from '@shared/theme';
import { AI_SCHEDULE_DETAILS_MAX_LENGTH, AI_SCHEDULE_SUMMARY_MAX_LENGTH, type AISchedule } from '../domain/AISchedule';
import { isAIScheduleRecurrence, nextAIScheduleTime, partsAt, wallTime, type AIScheduleRecurrence } from '../domain/AIScheduleTiming';
import { updateAIScheduleWithProjection } from '../application/AIScheduleProjectionOwner';
import { calendarDate, parseCalendarDay } from './proactiveLifeCalendar';
import { createStyles } from './AIScheduleDetail.styles';
import { createEditorStyles } from './AIScheduleEditor.styles';
import { resolveAIScheduleCommandErrorMessage } from './proactiveLifeViewModel';

const labels = { once: '不重复', daily: '每天', weekly: '每周', monthly: '每月' } as const;
const weekLabels = ['日', '一', '二', '三', '四', '五', '六'];
const pad = (value: number) => String(value).padStart(2, '0');

export function AIScheduleEditor({ schedule, projected, onCancel, onSaved }: {
  schedule: AISchedule;
  projected: boolean;
  onCancel(): void;
  onSaved(schedule: AISchedule, pending: boolean): void;
}) {
  const sheet = useThemedStyles(createStyles);
  const styles = useThemedStyles(createEditorStyles);
  const dark = useTheme().effects.glass.enabled;
  const rule = schedule.recurrence;
  const localTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const timeZone = rule?.timeZone ?? localTimeZone;
  const local = partsAt(Date.parse(schedule.remindAt), timeZone);
  const initialDate = `${local.year}-${pad(local.month)}-${pad(local.day)}`;
  const initialTime = `${pad(rule?.hour ?? local.hour)}:${pad(rule?.minute ?? local.minute)}`;
  const [summary, setSummary] = useState(schedule.summary);
  const [details, setDetails] = useState(schedule.details === schedule.summary ? '' : schedule.details);
  const [date, setDate] = useState(initialDate);
  const [time, setTime] = useState(initialTime);
  const [frequency, setFrequency] = useState<keyof typeof labels>(rule?.frequency ?? 'once');
  const [weekdays, setWeekdays] = useState(rule?.weekdays ?? [new Date(Date.UTC(local.year, local.month - 1, local.day)).getUTCDay()]);
  const [monthDay, setMonthDay] = useState(String(rule?.monthDay ?? local.day));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    const day = parseCalendarDay(date);
    if (day === null || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time.trim())) {
      setError('请输入有效日期和时间，例如 2027-04-16 和 09:30。');
      return;
    }
    const [hour, minute] = time.trim().split(':').map(Number);
    const recurrence: AIScheduleRecurrence | null = frequency === 'once' ? null : {
      frequency, timeZone, hour, minute,
      ...(frequency === 'weekly' ? { weekdays } : {}),
      ...(frequency === 'monthly' ? { monthDay: Number(monthDay) } : {}),
      ...(rule?.until ? { until: rule.until } : {}),
    };
    if (recurrence && !isAIScheduleRecurrence(recurrence)) {
      setError(frequency === 'weekly' ? '请至少选择一个星期几。' : '每月日期应在 1 到 31 之间。');
      return;
    }
    const timingChanged = date.trim() !== initialDate || time.trim() !== initialTime
      || frequency !== (rule?.frequency ?? 'once')
      || (frequency === 'weekly' && weekdays.join() !== rule?.weekdays?.join())
      || (frequency === 'monthly' && Number(monthDay) !== rule?.monthDay);
    const content = details.trim() || summary.trim();
    if (!timingChanged && summary.trim() === schedule.summary && content === schedule.details) { onCancel(); return; }
    // 只改文字时保留原期次及秒数，防止重排重复日程。
    let remindAt: string | undefined;
    if (timingChanged) {
      const selected = calendarDate(day);
      const at = wallTime(selected.getUTCFullYear(), selected.getUTCMonth() + 1, selected.getUTCDate(), { hour, minute, timeZone });
      const first = recurrence ? nextAIScheduleTime(recurrence, new Date(at - 1).toISOString()) : new Date(at).toISOString();
      if (!first || Date.parse(first) <= Date.now()) { setError('请选择未来的时间，并确认没有超过重复截止日期。'); return; }
      remindAt = first;
    }
    setBusy(true);
    setError('');
    try {
      const result = await updateAIScheduleWithProjection({
        ownerAIId: schedule.ownerAIId, scheduleId: schedule.scheduleId, expectedUpdatedAt: schedule.updatedAt,
        summary: summary.trim(), details: content, ...(timingChanged ? { remindAt, recurrence } : {}),
      });
      if (result.status === 'error') {
        setError(result.code === 'calendar_permission_required' ? '请先在权限与后台运行中开启系统日历权限。'
          : result.code === 'calendar_unavailable' ? '系统日历当前不可用，日程尚未修改。'
          : resolveAIScheduleCommandErrorMessage(result.code));
        return;
      }
      onSaved(result.schedule, result.projection.status === 'projection_failed' || !['synced', 'internal_only'].includes(result.calendar));
    } catch (failure) { setError(failure instanceof Error ? failure.message : '日程保存失败'); }
    finally { setBusy(false); }
  };
  return <View style={sheet.detailScroll}>
    <ScrollView keyboardShouldPersistTaps="handled" style={sheet.detailScroll} contentContainerStyle={[sheet.detailBody, sheet.detailSections]}>
      <Text style={sheet.scheduleTitle} accessibilityRole="header">编辑日程</Text>
      {projected ? <Text style={styles.note}>保存后会修改下一次安排及后续重复。</Text> : null}
      <View style={styles.section}>
        <InputField label="日程标题" value={summary} onChangeText={setSummary} maxLength={AI_SCHEDULE_SUMMARY_MAX_LENGTH}
          style={styles.field} editable={!busy} onDark={dark} />
        <InputField label="详细内容" value={details} onChangeText={setDetails} multiline autoGrow placeholder="可选"
          maxLength={AI_SCHEDULE_DETAILS_MAX_LENGTH} style={styles.field} editable={!busy} onDark={dark} />
      </View>
      <View style={styles.section}>
        <View style={styles.row}>
          <InputField label={frequency === 'once' ? '日期' : '起始日期'} value={date} onChangeText={setDate} placeholder="YYYY-MM-DD"
            style={styles.dateField} maxLength={10} autoCorrect={false} editable={!busy} onDark={dark} />
          <InputField label="时间（24 小时制）" value={time} onChangeText={setTime} placeholder="09:00"
            style={styles.timeField} maxLength={5} autoCorrect={false} editable={!busy} onDark={dark} />
        </View>
        {timeZone !== localTimeZone ? <Text style={styles.note}>按 {timeZone} 时区安排</Text> : null}
      </View>
      <View style={styles.section}>
        <Text style={styles.heading}>重复</Text>
        <View style={styles.row}>
          {(Object.keys(labels) as (keyof typeof labels)[]).map(value =>
            <ScheduleChoice key={value} label={labels[value]} selected={frequency === value}
              stretch disabled={busy} onPress={() => setFrequency(value)} />)}
        </View>
        {frequency === 'weekly' ? <View style={styles.row}>
          {weekLabels.map((label, index) => <ScheduleChoice key={label} label={label} accessibilityLabel={`周${label}`}
            selected={weekdays.includes(index)} disabled={busy}
            onPress={() => setWeekdays(weekdays.includes(index) ? weekdays.filter(value => value !== index) : [...weekdays, index].sort())} />)}
        </View> : null}
        {frequency === 'monthly' ? <>
          <InputField label="每月几号" value={monthDay} onChangeText={setMonthDay} keyboardType="number-pad"
            maxLength={2} style={styles.field} editable={!busy} onDark={dark} />
          <Text style={styles.note}>当月没有这一天时，按当月最后一天执行。</Text>
        </> : null}
      </View>
    </ScrollView>
    <View style={sheet.detailFooter}>
      <View style={styles.section}>
        {error ? <Text style={sheet.detailError} accessibilityRole="alert">{error}</Text> : null}
        <View style={styles.row}>
          <Button title="取消编辑" variant="text" textStyle={styles.heading} disabled={busy} onPress={onCancel} />
          <Button title={busy ? '正在保存…' : '保存日程'} style={styles.saveButton}
            disabled={busy || !summary.trim()} onPress={() => void save()} />
        </View>
      </View>
    </View>
  </View>;
}

function ScheduleChoice({ label, accessibilityLabel, selected, disabled, stretch, onPress }: {
  label: string; accessibilityLabel?: string; selected: boolean; disabled: boolean; stretch?: boolean; onPress(): void;
}) {
  const styles = useThemedStyles(createEditorStyles);
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ selected, disabled }}
    disabled={disabled} onPress={onPress}
    style={[styles.choice, stretch && styles.frequencyChoice, selected && styles.selectedChoice, disabled && styles.disabled]}>
    <Text style={[styles.choiceText, selected && styles.selectedText]}>{label}</Text>
  </Pressable>;
}
