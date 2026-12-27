import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { ActivityIndicator, RefreshControl, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CalendarClock, Heart } from 'lucide-react-native';
import { getAssistantDisplayName, listAIAssistantSummaries, type AIAssistantSummary } from '@features/assistants';
import { ThemedSurface, useTheme, useThemedStyles } from '@shared/theme';
import { AIAvatar, Button, KeyboardAvoidingContainer, NumberField, ToggleField } from '@shared/ui';
import { AutoSaveErrors } from '@shared/ui/AutoSaveErrors';
import { useAutoSaveDraft, useAutoSaveNavigation } from '@shared/ui/useAutoSaveDraft';
import NavigationHeader from '@shared/ui/NavigationHeader';
import CompanionAssistantList from './CompanionAssistantList';
import {
  configureLonging,
  getLongingSettings,
  inspectLonging,
  listLongingProfiles,
  updateLongingSettings,
} from '../application/LongingEngine';
import {
  formatNaturalDuration,
  getLongingItemStatus,
  isNaturalMinutes,
  MAX_NATURAL_MINUTES,
  MIN_NATURAL_MINUTES,
  type LongingDeferralReason,
  type LongingItem,
  type LongingItemStatus,
  type LongingProfileSummary,
  type LongingSettings,
} from '../domain/Longing';
import { createLongingStyles } from './LongingScreen.styles';
import { formatProactiveLifeFullDateTime } from './proactiveLifeViewModel';

const NATURAL_TIME_RANGE = `${MIN_NATURAL_MINUTES}–${MAX_NATURAL_MINUTES} 分钟`;

const GLOBAL_HELP_SECTIONS = [
  {
    title: '自然积满时间',
    body: `没有其他牵挂时，仅靠未联系时间积满 100% 所需的时间（${NATURAL_TIME_RANGE}）。私聊拉黑、新时刻、未读来信、期待事项与重要日期可能让 TA 更早想起你。`,
  },
  {
    title: '计分与唤醒',
    body: '自然积满时间已包含最后一次私聊后的 1 分钟冷静期，冷静期内时间分为零；两次思念行动至少间隔 5 分钟。达到 100% 时，TA 会结合近况自行决定行动或保持安静，每次唤醒可能消耗模型额度。',
  },
  {
    title: '单独调整',
    body: '默认时间对跟随默认的 AI 生效。点进具体 AI 可单独启停或设置专属时间；总开关关闭时全体暂停，个人设置仍会保留。',
  },
] as const;

const PERSONAL_HELP_SECTIONS = [
  {
    title: '个人开关与默认继承',
    body: '个人开关与自然积满时间仅影响这位 AI，不影响 AI 日程。时间留空或点「跟随默认」时使用全局默认设置；暂停期间不补计时间，重新启用后从头计时。',
  },
  {
    title: '思念值与唤醒',
    body: '思念值由安静时间和牵挂共同累积，包含私聊后的 1 分钟冷静期，两次思念行动至少间隔 5 分钟。达到 100% 后等待当前会话与到期日程空闲再行动，每次唤醒可能消耗模型额度。',
  },
  {
    title: '期待事项与重要日期',
    body: 'AI 可在交流或唤醒时通过工具记录期待事项与重要日期，影响之后想起你的时机；已计入过唤醒的事项会保留在列表中。',
  },
] as const;

const DEFERRAL_MESSAGES: Record<LongingDeferralReason, string> = {
  chat_busy: '这段私聊有其他回复或行动优先处理',
  schedule_pending: '有 AI 日程或未回复跟进优先处理',
  eligibility_changed: '本轮行动条件已变化',
  source_unavailable: '触发唤醒的时刻或来信已无法读取',
  review_interrupted: '本次检查未完成',
};

const ITEM_STATUS_LABELS: Record<LongingItemStatus, string> = {
  active: '生效中',
  upcoming: '待临近',
  used: '已计入',
  expired: '已过日期',
  muted: '未计分',
};

function describeItemMeta(item: LongingItem): string {
  return [
    item.date ? formatProactiveLifeFullDateTime(item.date) : '期待事项',
    item.date && item.leadHours && item.leadHours !== 24 ? `提前 ${item.leadHours} 小时留意` : null,
    item.link ? (item.link.type === 'memory' ? '关联记忆' : '关联协议') : null,
  ].filter(Boolean).join(' · ');
}

export default function LongingScreen({ aiId, onBack, onChoose }: {
  aiId?: string; onBack(): void; onChoose(id: string): void;
}) {
  const theme = useTheme();
  const styles = useThemedStyles(createLongingStyles);
  const glass = theme.effects.glass.enabled;
  const [settings, setSettings] = useState<LongingSettings>();
  const [assistants, setAssistants] = useState<AIAssistantSummary[]>([]);
  const [profiles, setProfiles] = useState<ReadonlyMap<string, LongingProfileSummary>>(new Map());
  const [snapshot, setSnapshot] = useState<Awaited<ReturnType<typeof inspectLonging>>>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [saveBlocked, setSaveBlocked] = useState(false);
  const revision = useRef(0);

  const refresh = useCallback(async (write?: () => Promise<unknown>) => {
    const ticket = ++revision.current;
    setBusy(true);
    try {
      await write?.();
      const [next, list, profileList] = await Promise.all([
        getLongingSettings(),
        listAIAssistantSummaries(),
        aiId ? Promise.resolve(null) : listLongingProfiles(),
      ]);
      const ai = list.find(item => item.id === aiId);
      const detail = ai ? await inspectLonging(ai.id, ai.canonicalConversationId) : null;
      if (ticket !== revision.current) return;
      setSettings(next);
      setAssistants(list);
      if (profileList) setProfiles(new Map(profileList.map(profile => [profile.aiId, profile])));
      setSnapshot(detail);
      setError(aiId && !ai ? '找不到这位 AI' : '');
    } catch (reason) {
      if (ticket === revision.current) setError(reason instanceof Error ? reason.message : '无法读取思念设置');
    } finally {
      if (ticket === revision.current) { setBusy(false); setRefreshing(false); }
    }
  }, [aiId]);

  useFocusEffect(useCallback(() => { void refresh(); }, [refresh]));

  const ai = assistants.find(item => item.id === aiId);
  const displayName = ai ? getAssistantDisplayName(ai) : '';
  const naturalMinutes = aiId ? snapshot?.state.preferences.naturalMinutes : settings?.naturalMinutes;
  const initial = useMemo(() => ({ minutes: naturalMinutes == null ? '' : String(naturalMinutes) }), [naturalMinutes]);
  const { draft, change, errors, saveError, commit, flush, restore } = useAutoSaveDraft({
    initial,
    enabled: settings !== undefined && (!aiId || snapshot !== null),
    parse: (currentDraft, changed) => {
      if (!changed.length) return { patch: null, accepted: [], errors: {} };
      const text = currentDraft.minutes.trim();
      if (aiId && !text) return { patch: null, accepted: ['minutes'], errors: {} };
      const value = /^\d+$/.test(text) ? Number(text) : NaN;
      return isNaturalMinutes(value)
        ? { patch: value, accepted: ['minutes'], errors: {} }
        : { patch: null, accepted: [], errors: { minutes: `请输入 ${NATURAL_TIME_RANGE}之间的整数。` } };
    },
    save: async (value: number | null) => {
      if (aiId) await configureLonging(aiId, { naturalMinutes: value });
      else await updateLongingSettings({ naturalMinutes: value! });
      await refresh();
    },
  });
  const { back, leave } = useAutoSaveNavigation(flush, onBack, () => setSaveBlocked(true));

  const trimmedMinutes = draft.minutes.trim();
  const parsedMinutes = /^\d+$/.test(trimmedMinutes) ? Number(trimmedMinutes) : NaN;
  const validDraftMinutes = isNaturalMinutes(parsedMinutes) ? parsedMinutes : null;

  const naturalFieldHint = useMemo(() => {
    if (!settings) return NATURAL_TIME_RANGE;
    if (aiId) {
      if (!trimmedMinutes) return `${NATURAL_TIME_RANGE} · 跟随默认（${formatNaturalDuration(settings.naturalMinutes)}）`;
      if (validDraftMinutes !== null && validDraftMinutes >= 60) {
        return `${NATURAL_TIME_RANGE} · ${formatNaturalDuration(validDraftMinutes)}`;
      }
      return `${NATURAL_TIME_RANGE}，留空跟随默认`;
    }
    return [
      NATURAL_TIME_RANGE,
      validDraftMinutes !== null && validDraftMinutes >= 60 ? formatNaturalDuration(validDraftMinutes) : null,
      !settings.enabled ? '总开关已关闭' : null,
    ].filter(Boolean).join(' · ');
  }, [aiId, settings, trimmedMinutes, validDraftMinutes]);

  const personalSwitchHint = useMemo(() => {
    if (!settings || !ai || !snapshot) return '';
    if (!settings.enabled) return '总开关已关闭 · 重新开启总开关后生效';
    if (snapshot.state.preferences.disabled) return '已暂停思念唤醒 · 重新启用后从头计时';
    if (!ai.model) return '尚未配置模型 · 暂时无法行动';
    if (ai.isBlocked) return '已被拉黑 · 暂时无法行动';
    if (snapshot.state.running) return '正在行动中';
    return snapshot.state.preferences.naturalMinutes != null
      ? `已启用 · 单独设置 ${formatNaturalDuration(snapshot.state.preferences.naturalMinutes)}`
      : `已启用 · 跟随默认（${formatNaturalDuration(settings.naturalMinutes)}）`;
  }, [ai, settings, snapshot]);

  const now = Date.now();
  const itemEntries = useMemo(() => {
    if (!snapshot) return [];
    const { items, weights } = snapshot.state.preferences;
    return items.map(item => ({ item, status: getLongingItemStatus(item, weights, now) }));
  }, [now, snapshot]);
  const activeItemCount = useMemo(
    () => itemEntries.filter(entry => entry.status === 'active' || entry.status === 'upcoming').length,
    [itemEntries],
  );

  return (
    <SafeAreaView style={styles.screenContainer} edges={glass ? ['left', 'right'] : ['top', 'left', 'right']}>
      <NavigationHeader
        title={ai ? `${displayName}的思念引擎` : '思念引擎'}
        onGoBack={back}
        includeTopInset={glass}
        help={{ sections: aiId ? PERSONAL_HELP_SECTIONS : GLOBAL_HELP_SECTIONS }}
      />
      <KeyboardAvoidingContainer style={styles.keyboardContainer}>
        <ScrollView
          style={styles.scrollView}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          refreshControl={(
            <RefreshControl
              refreshing={refreshing}
              enabled={!busy}
              onRefresh={() => { setRefreshing(true); void refresh(); }}
            />
          )}
        >
          {error ? (
            <View style={styles.errorCard}>
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}
          {busy && !settings ? (
            <View style={styles.loadingBox}>
              <ActivityIndicator color={theme.colors.brand.primary} />
            </View>
          ) : null}
          {settings && (!aiId || snapshot) ? (
            <>
              {ai && snapshot ? (
                <ThemedSurface variant="card" style={[styles.card, styles.firstCard]}>
                  <ToggleField
                    layout="inline"
                    rowStyle={styles.identitySwitchRow}
                    label={`启用${displayName}的思念引擎`}
                    hint={personalSwitchHint}
                    value={!snapshot.state.preferences.disabled}
                    disabled={busy}
                    leading={(
                      <AIAvatar
                        name={displayName}
                        avatarUrl={ai.avatar}
                        size="small"
                        shape="rounded"
                        style={styles.identityAvatar}
                      />
                    )}
                    onValueChange={enabled => void refresh(() => configureLonging(ai.id, { disabled: !enabled }))}
                  >
                    <View style={styles.identityCopy}>
                      <View style={styles.identityNameRow}>
                        <Text style={styles.identityName} numberOfLines={1}>{displayName}</Text>
                        {ai.isHostAI ? (
                          <View style={styles.hostTag}>
                            <Text style={styles.hostTagText}>主理</Text>
                          </View>
                        ) : null}
                      </View>
                      <Text style={styles.identitySubtitle}>{personalSwitchHint}</Text>
                    </View>
                  </ToggleField>
                  {snapshot.state.settings.enabled ? (
                    <View style={styles.meterSection}>
                      <View style={styles.meterHeaderRow}>
                        <Text style={styles.meterTitle}>{snapshot.state.running ? '正在行动' : '当前思念值'}</Text>
                        <Text style={styles.meterPercent}>{`${snapshot.score.score}%`}</Text>
                      </View>
                      <View style={styles.meterTrack}>
                        <View style={[styles.meterFill, { width: `${Math.min(100, Math.max(0, snapshot.score.score))}%` }]} />
                      </View>
                      <View style={styles.meterBreakdownRow}>
                        <View style={styles.meterBreakdownItem}>
                          <View style={styles.meterDotBrand} />
                          <Text style={styles.meterBreakdownText}>{`安静时间 ${Math.floor(snapshot.score.time)}%`}</Text>
                        </View>
                        <View style={styles.meterBreakdownItem}>
                          <View style={styles.meterDotSecondary} />
                          <Text style={styles.meterBreakdownText}>{`其他牵挂 ${Math.floor(snapshot.score.extra)}%`}</Text>
                        </View>
                      </View>
                      {snapshot.score.ready ? (
                        <View style={styles.statusCallout}>
                          <Text style={styles.statusCalloutText}>
                            {!ai.model
                              ? '尚未配置模型，暂时无法行动。'
                              : ai.isBlocked
                                ? '这位 AI 已被拉黑，暂时无法行动。'
                                : snapshot.deferredReview
                                  ? `${DEFERRAL_MESSAGES[snapshot.deferredReview.reason]}，将于 ${formatProactiveLifeFullDateTime(snapshot.deferredReview.until)} 再次检查。`
                                  : '已达到 100%，等待检查会话和日程。'}
                          </Text>
                        </View>
                      ) : null}
                    </View>
                  ) : null}
                </ThemedSurface>
              ) : null}

              <View style={styles.sectionHeaderRow}>
                <Text style={styles.sectionTitle}>{ai ? '自然积满时间' : '默认自然积满时间'}</Text>
                {aiId && trimmedMinutes ? (
                  <Button
                    title="跟随默认"
                    variant="text"
                    disabled={busy}
                    style={styles.resetButton}
                    textStyle={styles.resetButtonText}
                    onPress={() => change({ minutes: '' }, true)}
                  />
                ) : null}
              </View>
              <AutoSaveErrors
                error={saveError}
                blocked={saveBlocked && !!errors.minutes}
                retry={() => void commit()}
                restore={() => { void restore(); setSaveBlocked(false); }}
              />
              <ThemedSurface variant="card" style={styles.card}>
                <View style={styles.fieldCardContent}>
                  <NumberField
                    label="自然积满时间（分钟）"
                    hint={naturalFieldHint}
                    placeholder={aiId ? String(settings.naturalMinutes) : undefined}
                    value={draft.minutes}
                    onChangeText={minutes => change({ minutes })}
                    onBlur={() => void commit()}
                    error={errors.minutes}
                  />
                </View>
              </ThemedSurface>

              {snapshot ? (
                <>
                  <View style={styles.sectionHeaderRow}>
                    <Text style={styles.sectionTitle}>期待事项与重要日期</Text>
                    {itemEntries.length > 0 ? (
                      <Text style={styles.sectionMeta}>
                        {activeItemCount > 0 ? `${activeItemCount} 项生效` : `共 ${itemEntries.length} 项`}
                      </Text>
                    ) : null}
                  </View>
                  <ThemedSurface variant="card" style={styles.card}>
                    {itemEntries.length === 0 ? (
                      <View style={styles.emptyBox}>
                        <Text style={styles.emptyText}>TA 还没有记下特别惦记的事</Text>
                      </View>
                    ) : (
                      itemEntries.map(({ item, status }, index) => {
                        const active = status === 'active' || status === 'upcoming';
                        const Icon = item.date ? CalendarClock : Heart;
                        return (
                          <React.Fragment key={item.id}>
                            <View style={styles.itemRow}>
                              <View style={[styles.itemIconBox, active ? styles.itemIconBoxActive : styles.itemIconBoxMuted]}>
                                <Icon
                                  size={16}
                                  color={active ? theme.colors.brand.primary : theme.colors.text.tertiary}
                                />
                              </View>
                              <View style={styles.itemCopy}>
                                <Text style={[styles.itemTitle, !active && styles.itemTitleMuted]}>
                                  {item.text}
                                </Text>
                                <Text style={styles.itemMeta}>{describeItemMeta(item)}</Text>
                              </View>
                              <View style={[styles.itemBadge, active ? styles.itemBadgeActive : styles.itemBadgeMuted]}>
                                <Text style={active ? styles.itemBadgeTextActive : styles.itemBadgeTextMuted}>
                                  {ITEM_STATUS_LABELS[status]}
                                </Text>
                              </View>
                            </View>
                            {index < itemEntries.length - 1 ? <View style={styles.itemDivider} /> : null}
                          </React.Fragment>
                        );
                      })
                    )}
                  </ThemedSurface>
                </>
              ) : (
                <>
                  <View style={styles.sectionHeaderRow}>
                    <Text style={styles.sectionTitle}>单独调整</Text>
                    {assistants.length > 0 ? (
                      <Text style={styles.sectionMeta}>{`${assistants.length} 位 AI`}</Text>
                    ) : null}
                  </View>
                  <ThemedSurface variant="card" style={styles.card}>
                    <CompanionAssistantList
                      assistants={assistants}
                      profiles={profiles}
                      onChoose={id => void leave(() => onChoose(id))}
                    />
                  </ThemedSurface>
                </>
              )}
            </>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingContainer>
    </SafeAreaView>
  );
}
