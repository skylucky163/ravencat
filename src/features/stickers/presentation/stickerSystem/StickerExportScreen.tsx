/** 表情包导出页：命名、范围选择、缺图报告与保存/分享。 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InputField, KeyboardAvoidingContainer } from '@shared/ui';
import { ThemedSurface, useTheme } from '@shared/theme';
import { listStickerGroups, listUserStickersForExport } from '../../application/StickerQueries';
import {
  buildStickerExportPlan,
  saveStickerExportArchive,
  shareStickerExportArchive,
  writeStickerExportArchive,
} from '../../application/StickerPackExport';
import type { Sticker, StickerGroup } from '../../domain/Sticker';
import { StickerAnnotationStatus } from './StickerAnnotationStatus';
import { StickerThumbnail } from './StickerThumbnail';
import { useStickerTransferStyles } from './stickerTransferStyles';

type Scope = 'all' | 'group' | 'custom';

const SCOPES: readonly { kind: Scope; label: string }[] = [
  { kind: 'all', label: '全部' },
  { kind: 'group', label: '按分组' },
  { kind: 'custom', label: '自由多选' },
];

function toggleSelection<T>(current: Set<T>, id: T): Set<T> {
  const next = new Set(current);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function StickerExportScreen({
  onFinished,
  onBusyChange,
}: {
  onFinished: () => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const styles = useStickerTransferStyles();
  const theme = useTheme();
  const [name, setName] = useState('我的表情包');
  const [scope, setScope] = useState<Scope>('all');
  const [groupIds, setGroupIds] = useState<Set<string | null>>(() => new Set());
  const [stickers, setStickers] = useState<Sticker[]>([]);
  const [groups, setGroups] = useState<StickerGroup[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    Promise.all([listUserStickersForExport(), listStickerGroups()])
      .then(([items, groupRows]) => {
        if (!mounted) return;
        setStickers(items);
        setGroups(groupRows);
      })
      .catch((error) => {
        if (mounted) setErrorText(getErrorMessage(error));
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => { mounted = false; };
  }, []);

  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  const groupNameById = useMemo(() => new Map(groups.map(group => [group.id, group.name])), [groups]);

  const candidates = useMemo(() => {
    if (scope !== 'group') return stickers;
    return stickers.filter(sticker => groupIds.has(sticker.groupId));
  }, [groupIds, scope, stickers]);

  const selected = useMemo(() => {
    if (scope === 'custom') return stickers.filter(sticker => selectedIds.has(sticker.id));
    return candidates;
  }, [candidates, scope, selectedIds, stickers]);

  const annotationSummary = useMemo(() => {
    const counts = { ready: 0, pending: 0, manualRequired: 0, failed: 0, processing: 0 };
    for (const sticker of selected) {
      if (sticker.annotationStatus === 'manual_required') counts.manualRequired += 1;
      else counts[sticker.annotationStatus] += 1;
    }
    return counts;
  }, [selected]);

  const runExport = useCallback(async (mode: 'save' | 'share') => {
    if (working) return;
    setWorking(true);
    onBusyChange?.(true);
    setStatusText(null);
    setErrorText(null);
    try {
      const plan = await buildStickerExportPlan(selected, name);
      if (plan.missing.length > 0) {
        setErrorText(`有 ${plan.missing.length} 个表情无法取得原图，导出已取消：`
          + plan.missing.map(item => `${item.name}（${item.reason}）`).join('；'));
        return;
      }
      const archive = await writeStickerExportArchive(plan);
      if (mode === 'save') {
        const outcome = await saveStickerExportArchive(archive);
        setStatusText(outcome === 'saved' ? `已保存 ${archive.displayName}` : '已取消保存，文件未写出');
      } else {
        await shareStickerExportArchive(archive);
        setStatusText('已打开系统分享面板');
      }
    } catch (error) {
      setErrorText(getErrorMessage(error));
    } finally {
      setWorking(false);
      onBusyChange?.(false);
    }
  }, [name, onBusyChange, selected, working]);

  return (
    <KeyboardAvoidingContainer style={styles.container}>
      {loading ? (
        <ActivityIndicator style={{ marginTop: 40 }} size="large" />
      ) : (
        <FlatList
          data={scope === 'custom' ? stickers : candidates}
          keyboardShouldPersistTaps="handled"
          keyExtractor={item => item.id}
          contentContainerStyle={styles.scrollContent}
          ListHeaderComponent={(
            <View>
              <InputField
                label="表情包名称"
                value={name}
                onChangeText={setName}
                maxLength={80}
                editable={!working}
                hint="导出文件名为「名称.zip」，包含图片、名称、含义、标签和情绪。"
              />
              <Text style={styles.sectionTitle}>导出范围</Text>
              <View style={styles.chipRow}>
                {SCOPES.map((item) => (
                  <TouchableOpacity
                    key={item.kind}
                    accessibilityRole="button"
                    accessibilityLabel={`导出范围：${item.label}`}
                    style={[styles.chip, scope === item.kind && styles.chipActive]}
                    disabled={working}
                    onPress={() => setScope(item.kind)}
                  >
                    <Text style={[styles.chipText, scope === item.kind && styles.chipTextActive]}>{item.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              {scope === 'group' ? (
                <>
                  <Text style={styles.sectionTitle}>选择分组（可多选）</Text>
                  <View style={styles.chipRow}>
                    {[{ id: null, name: '未分组' }, ...groups].map((group) => {
                      const checked = groupIds.has(group.id);
                      return (
                        <TouchableOpacity
                          key={group.id ?? 'ungrouped'}
                          accessibilityRole="checkbox"
                          accessibilityLabel={`选择分组：${group.name}`}
                          accessibilityState={{ checked }}
                          style={[styles.chip, checked && styles.chipActive]}
                          disabled={working}
                          onPress={() => setGroupIds(current => toggleSelection(current, group.id))}
                        >
                          <Text style={[styles.chipText, checked && styles.chipTextActive]}>{group.name}</Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </>
              ) : null}

              <ThemedSurface variant="card" style={[styles.card, { marginTop: theme.spacing.md }]}>
                <Text style={styles.resultLine}>
                  已选 {selected.length} 张 · 已标注 {annotationSummary.ready} · 待识别 {annotationSummary.pending} · 待手填 {annotationSummary.manualRequired}
                  {annotationSummary.processing > 0 ? ` · 识别中 ${annotationSummary.processing}` : ''}
                  {annotationSummary.failed > 0 ? ` · 识别失败 ${annotationSummary.failed}` : ''}
                </Text>
                <Text style={styles.hint}>缺图会逐项报告并取消导出，不会静默漏项。</Text>
              </ThemedSurface>

              <View style={styles.actionRow}>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="保存到文件"
                  style={[styles.actionButton, (working || selected.length === 0) && styles.actionButtonDisabled]}
                  disabled={working || selected.length === 0}
                  onPress={() => { void runExport('save'); }}
                >
                  <Text style={styles.actionButtonText}>{working ? '处理中…' : '保存到文件'}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="系统分享"
                  style={[styles.actionButton, styles.actionButtonPrimary,
                    (working || selected.length === 0) && styles.actionButtonDisabled]}
                  disabled={working || selected.length === 0}
                  onPress={() => { void runExport('share'); }}
                >
                  <Text style={[styles.actionButtonText, styles.actionButtonTextPrimary]}>系统分享</Text>
                </TouchableOpacity>
              </View>

              {errorText ? <Text style={styles.errorText}>{errorText}</Text> : null}
              {statusText ? <Text style={styles.hint}>{statusText}</Text> : null}

              <View style={styles.actionRow}>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="返回"
                  style={styles.actionButton}
                  disabled={working}
                  onPress={onFinished}
                >
                  <Text style={styles.actionButtonText}>返回</Text>
                </TouchableOpacity>
              </View>

              <Text style={styles.sectionTitle}>
                {scope === 'custom' ? '点击选择要导出的表情' : '将导出的表情'}
              </Text>
            </View>
          )}
          ListEmptyComponent={<Text style={styles.stateText}>当前范围没有可导出的表情</Text>}
          renderItem={({ item }) => {
            const checked = scope === 'custom' ? selectedIds.has(item.id) : true;
            return (
              <ThemedSurface variant="card" style={[styles.card, { marginBottom: theme.spacing.sm }]}>
                <TouchableOpacity
                  accessibilityRole={scope === 'custom' ? 'checkbox' : 'button'}
                  accessibilityLabel={`${checked ? '取消选择' : '选择'}${item.name}`}
                  accessibilityState={scope === 'custom' ? { checked } : undefined}
                  style={styles.previewRow}
                  disabled={scope !== 'custom' || working}
                  onPress={() => setSelectedIds(current => toggleSelection(current, item.id))}
                >
                  <StickerThumbnail sticker={item} style={styles.thumbnail} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.previewLabel} numberOfLines={1}>{item.name}</Text>
                    {item.annotationStatus === 'pending' ? (
                      <Text style={styles.previewMeta}>待识别</Text>
                    ) : (
                      <StickerAnnotationStatus status={item.annotationStatus} recognitionEnabled={null}
                        manuallyRequested={false} style={styles.previewMeta} />
                    )}
                    <Text style={styles.previewMeta}>
                      {item.groupId ? groupNameById.get(item.groupId) ?? '未知分组' : '未分组'}
                    </Text>
                  </View>
                  {scope === 'custom' ? (
                    <Ionicons
                      name={checked ? 'checkmark-circle' : 'ellipse-outline'}
                      size={22}
                      color={checked ? theme.colors.brand.primary : theme.colors.icon.secondary}
                    />
                  ) : null}
                </TouchableOpacity>
              </ThemedSurface>
            );
          }}
        />
      )}
    </KeyboardAvoidingContainer>
  );
}
