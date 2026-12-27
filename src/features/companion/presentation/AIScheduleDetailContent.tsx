import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { CalendarClock, ChevronDown, ChevronUp } from 'lucide-react-native';
import { useTheme, useThemedStyles } from '@shared/theme';
import { Button, showAppDialog } from '@shared/ui';
import { cancelAIScheduleWithProjection, getProactiveLifeScheduleDetail, removeAIScheduleCalendarEvents } from '../application';
import type { AISchedule } from '../domain/AISchedule';
import type { ProactiveLifeScheduleDetail } from '../domain/ProactiveLifeReadRepository';
import {
  canCancelAISchedule, describeProactiveLifeScheduleResult, formatProactiveLifeClock, formatProactiveLifeDate,
  formatProactiveLifeFullDateTime, proactiveLifeRecurrenceLabel, resolveAIScheduleCommandErrorMessage,
} from './proactiveLifeViewModel';
import { createStyles } from './AIScheduleDetail.styles';
import { AIScheduleEditor } from './AIScheduleEditor';

export default function AIScheduleDetailContent({
  scheduleId,
  occurrenceAt,
  ownerAIId,
  onClose,
  onChanged,
}: {
  scheduleId: string;
  occurrenceAt?: string;
  ownerAIId: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const [detail, setDetail] = useState<ProactiveLifeScheduleDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [removingCalendar, setRemovingCalendar] = useState(false);
  const [calendarNotice, setCalendarNotice] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [showRecords, setShowRecords] = useState(false);

  useEffect(() => {
    let active = true;
    void getProactiveLifeScheduleDetail({ scheduleId, ownerAIId }).then((result) => {
      if (!active) return;
      if (result) {
        setDetail(result);
      } else {
        setLoadError(resolveAIScheduleCommandErrorMessage('not_found'));
      }
    }).catch((error: unknown) => {
      if (active) setLoadError(toMessage(error, '无法读取日程详情。'));
    });
    return () => { active = false; };
  }, [scheduleId, ownerAIId]);

  const confirmCancel = useCallback((scheduleToCancel: AISchedule) => {
    showAppDialog({
      title: scheduleToCancel.recurrence
        ? '停止这条日程的后续重复？'
        : scheduleToCancel.triggerKind === 'unanswered'
          ? '停止本次未回复跟进？'
          : '终止这条日程？',
      message: scheduleToCancel.summary,
      buttons: [
        {
          text: '终止日程',
          style: 'destructive',
          onPress: () => void (async () => {
            setCancelling(true);
            setActionError(null);
            try {
              const outcome = await cancelAIScheduleWithProjection({ scheduleId, ownerAIId });
              if (outcome.status === 'cancelled') {
                onChanged();
                onClose();
              } else {
                setActionError(resolveAIScheduleCommandErrorMessage(outcome.code));
              }
            } catch (error) {
              setActionError(toMessage(error, '操作失败，请稍后重试。'));
            } finally {
              setCancelling(false);
            }
          })(),
        },
        { text: '再想想', style: 'cancel' },
      ],
    });
  }, [scheduleId, ownerAIId, onChanged, onClose]);

  const removeCalendar = useCallback(async (selected: AISchedule) => {
    setRemovingCalendar(true);
    setActionError(null);
    setCalendarNotice(null);
    try {
      const outcome = await removeAIScheduleCalendarEvents({ ownerAIId,
        scope: selected.recurrence ? 'series' : 'schedule', scheduleId: selected.scheduleId });
      if (outcome.status === 'error') {
        setActionError(resolveAIScheduleCommandErrorMessage(outcome.code));
      } else {
        setDetail(current => current && { ...current, schedule: { ...current.schedule, systemCalendar: false } });
        onChanged();
        setCalendarNotice(outcome.calendar === 'synced'
          ? '系统日历提醒已移除，应用内日程和后续重复仍保留。'
          : '已关闭系统日历同步，应用内日程仍保留；旧系统事件尚未全部移除，请恢复日历权限或服务后回到应用同步。');
      }
    } catch (error) { setActionError(toMessage(error, '系统日历提醒移除失败。')); }
    finally { setRemovingCalendar(false); }
  }, [ownerAIId, onChanged]);

  if (loadError) {
    return (
      <View style={styles.detailBody}>
        <Text style={styles.detailError}>{loadError}</Text>
      </View>
    );
  }
  if (!detail) {
    return (
      <View style={styles.detailLoading}>
        <ActivityIndicator color={theme.colors.brand.primary} />
      </View>
    );
  }

  const { schedule, resultReason } = detail;
  const canCancel = canCancelAISchedule(schedule, new Date());
  const canEdit = canCancel && schedule.triggerKind === 'scheduled';
  const busy = cancelling || removingCalendar;
  const plannedAt = occurrenceAt ?? schedule.remindAt;
  const recurrence = schedule.recurrence;
  const iconColor = theme.effects.glass.enabled ? theme.colors.text.inverse : theme.colors.icon.secondary;
  const resultMessage = occurrenceAt
    ? schedule.status === 'scheduled' ? null : '日程状态已变化，请刷新后查看后续安排。'
    : describeProactiveLifeScheduleResult(schedule, resultReason, Date.now());

  if (editing) {
    return <AIScheduleEditor schedule={schedule} projected={Boolean(occurrenceAt)}
      onCancel={() => setEditing(false)} onSaved={(value, pending) => {
        setEditing(false);
        setDetail({ schedule: value, resultReason: null });
        setSaveNotice(pending ? '日程已保存，后台提醒尚未同步。请检查日历权限后回到应用。' : null);
        onChanged();
        if (occurrenceAt) onClose();
      }} />;
  }

  return (
    <View style={styles.detailScroll}>
      <ScrollView keyboardShouldPersistTaps="handled" style={styles.detailScroll} contentContainerStyle={[styles.detailBody, styles.detailSections]}>
        <Text style={styles.scheduleTitle} accessibilityRole="header">{schedule.summary}</Text>
        <View style={styles.plannedCard}>
          <View style={styles.plannedIcon}>
            <CalendarClock size={22} color={iconColor} />
          </View>
          <View style={styles.plannedContent}>
            <Text style={styles.detailTime}>计划 · {formatProactiveLifeDate(plannedAt)}</Text>
            <Text style={styles.plannedClock}>{formatProactiveLifeClock(plannedAt)}</Text>
            {recurrence ? (
              <Text style={styles.detailTime}>{proactiveLifeRecurrenceLabel(recurrence)}
                {recurrence.until ? ` · 至 ${formatProactiveLifeDate(recurrence.until)}` : ''}
              </Text>
            ) : null}
          </View>
        </View>
        {schedule.details && schedule.details !== schedule.summary ? (
          <Text style={styles.detailDetails}>{schedule.details}</Text>
        ) : null}
        {schedule.triggerKind === 'unanswered' ? <Text style={styles.detailTime}>未回复跟进</Text> : null}
        {resultMessage ? (
          <View style={styles.recordGroup}>
            <Text style={styles.detailSummary}>执行情况</Text>
            <Text style={styles.detailDetails}>{resultMessage}</Text>
          </View>
        ) : null}
        <View style={styles.records}>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: showRecords }}
            onPress={() => setShowRecords(value => !value)} style={styles.recordsToggle}>
            <Text style={styles.detailDetails}>日程记录</Text>
            {showRecords ? <ChevronUp size={16} color={iconColor} /> : <ChevronDown size={16} color={iconColor} />}
          </Pressable>
          {showRecords ? <View style={styles.recordGroup}>
            {schedule.sourceExcerpt ? <>
              <Text style={styles.detailSummary}>来源对话</Text>
              <Text style={styles.detailDetails}>{schedule.sourceExcerpt}</Text>
            </> : null}
            <Text style={styles.detailTime}>创建于 {formatProactiveLifeFullDateTime(schedule.createdAt)}</Text>
            {!occurrenceAt && schedule.claimedAt ? (
              <Text style={styles.detailTime}>实际开始于 {formatProactiveLifeFullDateTime(schedule.claimedAt)}</Text>
            ) : null}
          </View> : null}
        </View>
        {schedule.systemCalendar || canCancel ? <View style={styles.secondaryActions}>
          {schedule.systemCalendar ? <Button
            title={removingCalendar ? '正在移除…' : recurrence ? '移除系列日历提醒' : '移除系统日历提醒'}
            variant="text" textStyle={styles.detailDetails} disabled={busy} onPress={() => void removeCalendar(schedule)}
          /> : null}
          {canCancel ? <Button
            title={cancelling ? '正在终止…' : recurrence ? '停止后续重复' : schedule.triggerKind === 'unanswered' ? '停止本次跟进' : '终止日程'}
            variant="text" textStyle={styles.detailError} disabled={busy} onPress={() => confirmCancel(schedule)}
          /> : null}
        </View> : null}
        {actionError ? <Text style={styles.detailError} accessibilityRole="alert">{actionError}</Text> : null}
        {calendarNotice ? <Text style={styles.detailDetails}>{calendarNotice}</Text> : null}
        {saveNotice ? <Text style={styles.detailDetails}>{saveNotice}</Text> : null}
      </ScrollView>
      {canEdit ? (
        <View style={styles.detailFooter}>
          <Button
            title="编辑日程"
            disabled={busy}
            onPress={() => { setActionError(null); setSaveNotice(null); setEditing(true); }}
          />
        </View>
      ) : null}
    </View>
  );
}

function toMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}
