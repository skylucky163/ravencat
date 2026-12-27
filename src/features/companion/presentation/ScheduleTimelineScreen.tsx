import React, { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { ActivityIndicator, FlatList, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ChevronRight } from 'lucide-react-native';
import { getAssistantDisplayName, listAIAssistantSummaries } from '@features/assistants';
import { ThemedSurface, useTheme, useThemedStyles } from '@shared/theme';
import { Button, ModalSheet, SegmentedTabs } from '@shared/ui';
import NavigationHeader from '@shared/ui/NavigationHeader';
import { listScheduleTimeline, type ProactiveLifeCalendarItem } from '../application/ProactiveLifeReadQueries';
import type { ScheduleTimelineQuery } from '../domain/ProactiveLifeReadRepository';
import AIScheduleDetailContent from './AIScheduleDetailContent';
import { createStyles } from './CompanionSettingsShared.styles';
import { formatProactiveLifeClock, formatProactiveLifeDate, proactiveLifeCompletionDispositionLabel, proactiveLifeRecurrenceLabel } from './proactiveLifeViewModel';

type Period = ScheduleTimelineQuery['period'];
type Page = Awaited<ReturnType<typeof listScheduleTimeline>>;
const periods: { value: Period; label: string }[] = [
  { value: 'future', label: '未来日程' },
  { value: 'history', label: '日程记录' },
];

export default function ScheduleTimelineScreen({ onBack }: { onBack: () => void }) {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const glass = theme.effects.glass.enabled;
  const [period, setPeriod] = useState<Period>('future');
  return <SafeAreaView style={styles.screenContainer} edges={glass ? ['left', 'right', 'bottom'] : ['top', 'left', 'right', 'bottom']}>
    <NavigationHeader title="AI 日程" onGoBack={onBack} includeTopInset={glass} />
    <SegmentedTabs<Period> options={periods} value={period} onChange={setPeriod} />
    <ScheduleTimeline key={period} period={period} />
  </SafeAreaView>;
}

function ScheduleTimeline({ period }: { period: Period }) {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const [page, setPage] = useState<Page>();
  const [names, setNames] = useState(new Map<string, string>());
  const [detail, setDetail] = useState<ProactiveLifeCalendarItem['item'] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const request = useRef(0);
  const asOf = useRef('');

  const load = useCallback(async (previous?: Page) => {
    const ticket = ++request.current;
    const now = previous ? asOf.current : new Date().toISOString();
    setLoading(true);
    setError('');
    try {
      const [next, people] = await Promise.all([
        listScheduleTimeline({ period, now, after: previous?.nextCursor, limit: 30 }),
        previous ? null : listAIAssistantSummaries(),
      ]);
      if (ticket !== request.current) return;
      asOf.current = now;
      if (people) setNames(new Map(people.map(ai => [ai.id, getAssistantDisplayName(ai)])));
      const incoming = new Set(next.items.map(entry => entry.item.sourceId));
      setPage({ ...next, items: [...(previous?.items.filter(entry => !incoming.has(entry.item.sourceId)) ?? []), ...next.items] });
    } catch (reason) {
      if (ticket === request.current) setError(reason instanceof Error ? reason.message : '无法读取日程');
    } finally {
      if (ticket === request.current) setLoading(false);
    }
  }, [period]);

  useFocusEffect(useCallback(() => {
    void load();
    return () => { request.current++; };
  }, [load]));

  return <>
    <FlatList style={styles.scrollView} contentContainerStyle={styles.scrollContent} data={page?.items}
      refreshing={loading && !!page} onRefresh={() => void load()} keyExtractor={entry => entry.item.sourceId}
      ListEmptyComponent={loading ? <ActivityIndicator style={styles.assistantEmpty} color={theme.colors.brand.primary} />
        : !error ? <Text style={styles.assistantEmpty}>{period === 'future' ? '还没有未来日程。' : '还没有日程记录。'}</Text> : null}
      ListFooterComponent={error || page?.nextCursor ? <View style={styles.pickerFeedback}>
        {error ? <Text style={styles.errorText}>{error}</Text> : null}
        <Button title={error ? '重新读取' : '加载更多日程'} variant="outline" disabled={loading}
          onPress={() => void load(error ? undefined : page)} />
      </View> : null}
      renderItem={({ item: entry, index }) => {
        const { item } = entry;
        const day = formatProactiveLifeDate(item.plannedAt);
        const firstOfDay = index === 0 || day !== formatProactiveLifeDate(page!.items[index - 1].item.plannedAt);
        const status = entry.kind === 'history' ? proactiveLifeCompletionDispositionLabel(entry.item.completionDisposition, entry.item.modelResponded)
          : entry.kind === 'running' ? '正在执行' : item.recurrence ? proactiveLifeRecurrenceLabel(item.recurrence) : null;
        return <>
          {firstOfDay ? <Text style={styles.sectionTitle} accessibilityRole="header">{day}</Text> : null}
          <ThemedSurface variant="card" style={[styles.card, !firstOfDay && styles.sectionCard]}>
            <TouchableOpacity style={styles.scheduleRow} accessibilityRole="button" onPress={() => setDetail(item)}>
              <Text style={styles.scheduleTime}>{formatProactiveLifeClock(item.plannedAt)}</Text>
              <View style={styles.featureCopy}>
                <Text style={styles.entryTitle}>{item.summary}</Text>
                <Text style={styles.scheduleSummary}>{[names.get(item.ownerAIId) ?? '已移除的 AI', item.triggerKind === 'unanswered' ? '未回复跟进' : null, status].filter(Boolean).join(' · ')}</Text>
              </View>
              <ChevronRight size={18} color={theme.colors.text.tertiary} />
            </TouchableOpacity>
          </ThemedSurface>
        </>;
      }} />
    <ModalSheet visible={detail !== null} onClose={() => setDetail(null)} title="日程详情">
      {detail ? <AIScheduleDetailContent scheduleId={detail.sourceId} ownerAIId={detail.ownerAIId}
        onClose={() => setDetail(null)} onChanged={() => void load()} /> : null}
    </ModalSheet>
  </>;
}
