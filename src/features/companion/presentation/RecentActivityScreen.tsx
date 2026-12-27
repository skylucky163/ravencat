import React, { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { FlatList, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ChevronDown, ChevronUp, Heart, CalendarClock, MessageCircle } from 'lucide-react-native';
import { getAssistantDisplayName, listAIAssistantSummaries } from '@features/assistants';
import { ThemedSurface, useTheme, useThemedStyles } from '@shared/theme';
import { Button } from '@shared/ui';
import NavigationHeader from '@shared/ui/NavigationHeader';
import { recentActivities } from '../application/LongingEngine';
import { createStyles } from './CompanionSettingsShared.styles';
import { formatProactiveLifeFullDateTime } from './proactiveLifeViewModel';

type Entry = Awaited<ReturnType<typeof recentActivities>>['items'][number];
const titles = { longing: '思念唤醒', scheduled: '日程唤醒', unanswered: '未回复跟进' };

function outcome(entry: Entry) {
  if (entry.status === 'running') return '正在行动';
  if (entry.status === 'skipped') return '未单独执行';
  const code = entry.proof?.terminalCode;
  if (entry.status === 'interrupted' || code === 'INTERRUPTED' || code === 'CANCELLED_BY_USER') return '已中断';
  if (entry.status === 'failed' || (code && code !== 'COMPLETED')) return '执行失败';
  if (entry.proof?.silentReason && !entry.proof.firstVisibleAt) return '选择了静默';
  if (!entry.proof) return '已结束';
  return entry.proof.firstVisibleAt ? '已发私聊' : '未发私聊';
}

export default function RecentActivityScreen({ aiId, onBack }: {
  aiId?: string; onBack(): void;
}) {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const glass = theme.effects.glass.enabled;
  const [names, setNames] = useState(new Map<string, string>());
  const [items, setItems] = useState<Entry[]>([]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const revision = useRef(0);
  const load = useCallback(async (before?: Entry) => {
    const ticket = ++revision.current;
    setBusy(true);
    try {
      const [page, people] = await Promise.all([recentActivities(aiId, before), listAIAssistantSummaries()]);
      if (ticket !== revision.current) return;
      setNames(new Map(people.map(ai => [ai.id, getAssistantDisplayName(ai)])));
      setItems(previous => before ? [...previous, ...page.items] : page.items);
      setMore(page.hasMore);
      setError('');
    } catch (reason) {
      if (ticket === revision.current) setError(reason instanceof Error ? reason.message : '无法读取最近活动');
    } finally {
      if (ticket === revision.current) setBusy(false);
    }
  }, [aiId]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  return <SafeAreaView style={styles.screenContainer} edges={glass ? ['left', 'right'] : ['top', 'left', 'right']}>
    <NavigationHeader title={aiId && names.has(aiId) ? names.get(aiId) + '的最近活动' : '最近活动'} onGoBack={onBack} includeTopInset={glass} />
    <FlatList style={styles.scrollView} contentContainerStyle={styles.scrollContent} data={items}
      refreshing={busy} onRefresh={() => void load()} keyExtractor={item => item.source + ':' + item.id}
      ListHeaderComponent={error ? <Text style={[styles.errorCard, styles.errorText]}>{error}</Text> : null}
      ListEmptyComponent={!busy && !error ? <Text style={styles.assistantEmpty}>还没有主动活动。日程和思念唤醒的记录会出现在这里。</Text> : null}
      ListFooterComponent={more ? <View style={styles.pickerFeedback}>
        <Button title="更早的活动" variant="outline" disabled={busy} onPress={() => void load(items[items.length - 1])} />
      </View> : null}
      renderItem={({ item, index }) => {
        const Icon = item.source === 'longing' ? Heart : item.source === 'scheduled' ? CalendarClock : MessageCircle;
        const time = new Date(item.at);
        const first = index === 0 || new Date(items[index - 1].at).toDateString() !== time.toDateString();
        const silentReason = item.proof?.silentReason && !item.proof.firstVisibleAt ? item.proof.silentReason : null;
        const key = item.source + ':' + item.id;
        const open = expanded.has(key);
        const toggleSilence = () => setExpanded(previous => {
          const next = new Set(previous);
          if (next.has(key)) next.delete(key); else next.add(key);
          return next;
        });
        return <>
          {first ? <Text style={styles.sectionTitle}>{time.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' })}</Text> : null}
          <ThemedSurface variant="card" style={[styles.card, !first && styles.sectionCard]}>
            <View style={styles.scheduleRow}>
              <Icon color={theme.colors.brand.primary} size={20} />
              <View style={styles.featureCopy}>
                <Text style={styles.scheduleTime}>{formatProactiveLifeFullDateTime(item.at)} · {outcome(item)}</Text>
                <Text style={styles.entryTitle}>{aiId ? '' : (names.get(item.aiId) ?? '已移除的 AI') + ' · '}{titles[item.source]}</Text>
                <Text style={styles.scheduleSummary}>{item.summary}</Text>
                {item.actions.map((text, i) => <Text key={i} style={styles.assistantSummary}>{text}</Text>)}
                {item.proof?.firstVisibleAt && outcome(item) !== '已发私聊' ? <Text style={styles.assistantSummary}>已发出私聊消息</Text> : null}
              </View>
            </View>
            {silentReason ? <View style={styles.silenceBlock}>
              <TouchableOpacity accessibilityRole="button" accessibilityState={{ expanded: open }}
                accessibilityHint={open ? '收起静默理由' : '展开静默理由'}
                onPress={toggleSilence} style={styles.silenceRow}>
                <Text style={styles.silenceLabel}>TA 选择了静默</Text>
                {open ? <ChevronUp size={16} color={theme.colors.text.tertiary} />
                  : <ChevronDown size={16} color={theme.colors.text.tertiary} />}
              </TouchableOpacity>
              {open ? <Text style={styles.silenceReason}>{silentReason}</Text> : null}
            </View> : null}
          </ThemedSurface>
        </>;
      }} />
  </SafeAreaView>;
}
