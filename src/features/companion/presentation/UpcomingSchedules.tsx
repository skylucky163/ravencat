/** 从日期跳转弹层直接定位未来安排，避免用户必须先记住日期。 */
import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, Pressable, Text, View } from 'react-native';
import { Button } from '@shared/ui';
import { useThemedStyles } from '@shared/theme';
import { listFutureAISchedules } from '../application';
import type { AIScheduleListPage } from '../domain/AIScheduleRepository';
import { calendarDay } from './proactiveLifeCalendar';
import { formatProactiveLifeFullDateTime } from './proactiveLifeViewModel';
import { createStyles } from './AIScheduleDetail.styles';

export default function UpcomingSchedules({ aiId, onChoose, children }: {
  aiId: string; onChoose(day: number): void; children: React.ReactElement;
}) {
  const styles = useThemedStyles(createStyles);
  const [page, setPage] = useState<AIScheduleListPage>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const load = useCallback(async (previous?: AIScheduleListPage) => {
    setLoading(true);
    setError('');
    try {
      const next = await listFutureAISchedules(aiId, previous?.nextCursor);
      if (previous) {
        const incoming = new Set(next.items.map(item => item.scheduleId));
        next.items = [...previous.items.filter(item => !incoming.has(item.scheduleId)), ...next.items];
      }
      setPage(next);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法读取未来日程');
    } finally {
      setLoading(false);
    }
  }, [aiId]);
  useEffect(() => { void load(); }, [load]);
  return <FlatList keyboardShouldPersistTaps="handled" style={styles.detailScroll}
    ListHeaderComponent={<>{children}<Text style={styles.upcomingHeading}>未来日程</Text></>}
    data={page?.items} keyExtractor={item => item.scheduleId}
    renderItem={({ item }) => <Pressable style={styles.detailBody} accessibilityRole="button"
      onPress={() => onChoose(calendarDay(new Date(item.remindAt)))}>
      <Text style={styles.detailTime}>{formatProactiveLifeFullDateTime(item.remindAt)}</Text>
      <Text style={styles.detailSummary}>{item.summary}</Text>
    </Pressable>}
    ListEmptyComponent={!loading && !error ? <Text style={[styles.detailDetails, styles.detailBody]}>还没有未来日程。</Text> : null}
    ListFooterComponent={error || page?.nextCursor ? <View style={styles.detailBody}>
      {error ? <Text style={styles.detailError}>{error}</Text> : null}
      <Button title={error ? '重新读取' : '加载更多日程'} disabled={loading} variant="outline" onPress={() => void load(page)} />
    </View> : null} />;
}
