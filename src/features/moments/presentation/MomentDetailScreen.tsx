/** 单帖以用户权限读取最新事实；从聊天打开不会替任何 AI 消费未读或绕过 ACL。 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, EmptyState, NavigationHeader, showAppDialog } from '@shared/ui';
import { useThemedStyles, type PresentationTheme } from '@shared/theme';
import { subscribeMomentMediaAnalysisUpdated } from '../application/MomentMediaAnalysis';
import { subscribeMomentEdited } from '../application/EditMoment';
import {
  failedMomentMentions, retryMomentMention, subscribeMomentChanges, getMomentRecord,
  createUserMomentComment, createUserMomentLike, removeUserMomentLike,
  removeMomentRecord, removeMomentCommentById, type MomentRecord,
} from '../presentationFacade';
import MomentItem from './MomentItem';

export default function MomentDetailScreen({ momentId, commentId, onBack }: { momentId: string; commentId?: string; onBack(): void }) {
  const styles = useThemedStyles(createStyles);
  const scroll = useRef<ScrollView>(null);
  const content = useRef<View>(null);
  const located = useRef(false);
  const [failures, setFailures] = useState<Awaited<ReturnType<typeof failedMomentMentions>>>([]);
  const [record, setRecord] = useState<MomentRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision(value => value + 1), []);
  useEffect(() => {
    let active = true;
    setError(false);
    void Promise.all([getMomentRecord(momentId), failedMomentMentions(momentId)]).then(([value, mentions]) => {
      if (active) { setRecord(value); setFailures(mentions); }
    })
      .catch(() => { if (active) setError(true); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [momentId, revision]);
  useEffect(() => subscribeMomentChanges(kind => { if (kind !== 'inbox') reload(); }), [reload]);
  useEffect(() => subscribeMomentMediaAnalysisUpdated(reload), [reload]);
  useEffect(() => subscribeMomentEdited(id => { if (id === momentId) reload(); }), [reload, momentId]);
  const mutate = async (work: () => Promise<unknown>) => { await work(); reload(); };
  const like = (id: string, remove = false) => {
    void mutate(() => remove ? removeUserMomentLike(id) : createUserMomentLike(id)).catch(failure => {
      showAppDialog({ title: '操作失败', message: failure instanceof Error ? failure.message : '请稍后重试', tone: 'error' });
    });
  };
  return <SafeAreaView style={styles.screen} edges={['top', 'left', 'right', 'bottom']}>
    <NavigationHeader title="时刻详情" onGoBack={onBack} />
    {loading ? <ActivityIndicator style={styles.status} /> : error ? <View style={styles.status}><EmptyState title="读取失败" /><Button title="重试" onPress={reload} /></View>
      : record ? <ScrollView ref={scroll} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View ref={content} collapsable={false}>
          {failures.map(row => <Button key={row.deliveryId} title={row.name + ' 未能回应，点击重试'}
            onPress={() => {
              void retryMomentMention(row.deliveryId).catch(() => showAppDialog({ title: '重试失败', tone: 'error' }));
            }} />)}
          <MomentItem item={record} detail highlightCommentId={commentId}
            onTargetLayout={node => {
              // 只定位一次，互动刷新或展开图片后不抢走用户的滚动位置。
              if (located.current || !content.current) return;
              node.measureLayout(content.current, (_, y) => {
                located.current = true;
                scroll.current?.scrollTo({ y: Math.max(0, y - 80), animated: false });
              });
            }}
            onLike={id => like(id)} onUnlike={id => like(id, true)}
            onComment={(id, text, parent, mentions) => mutate(() => createUserMomentComment(id, text, parent, mentions))}
            onDelete={id => mutate(() => removeMomentRecord(id))}
            onDeleteComment={id => mutate(() => removeMomentCommentById(id))} onMediaUpdated={reload} />
        </View>
      </ScrollView>
        : <EmptyState title="这条时刻已删除" description="聊天中保留的是分享时的内容。" />}
  </SafeAreaView>;
}
const createStyles = (theme: PresentationTheme) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: theme.colors.background.screen }, status: { flex: 1, alignItems: 'center', justifyContent: 'center' }, content: { paddingBottom: 24 },
});
