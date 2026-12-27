/** 表情包图库：全部收藏项的浏览与基础 metadata 管理。 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { ThemedSurface, useTheme } from '@shared/theme';
import { EmptyState, ImageViewerModal, InputField, ModalSheet, showAppDialog } from '@shared/ui';
import {
  deleteStickerFromLibrary,
  editStickerMetadata,
  toggleStickerFavorite,
} from '../../application/StickerCommands';
import { getStickerById, listStickerGroups, listStickers, resolveStickerMedia } from '../../application/StickerQueries';
import type { Sticker, StickerGroup, StickerMetadataPatch } from '../../domain/Sticker';
import { useStickerSystemStyles } from './styles';
import { StickerAnnotationStatus } from './StickerAnnotationStatus';
import { StickerThumbnail } from './StickerThumbnail';
import { useStickerProcessingProgress } from './useStickerProcessingProgress';

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function StickerSystemLibraryScreen() {
  const styles = useStickerSystemStyles();
  const theme = useTheme();
  const { progress } = useStickerProcessingProgress();
  const [stickers, setStickers] = useState<Sticker[]>([]);
  const [groups, setGroups] = useState<StickerGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Sticker | null>(null);
  const [draftName, setDraftName] = useState('');
  const [draftDescription, setDraftDescription] = useState('');
  const [draftTags, setDraftTags] = useState('');
  const [draftEmotion, setDraftEmotion] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [previewUri, setPreviewUri] = useState<string | null>(null);
  const editorRequest = useRef(0);
  const nameError = draftName.trim() ? undefined : '请填写表情名称';

  const reload = useCallback(async () => {
    const [items, groupRows] = await Promise.all([
      listStickers({ mode: 'all' }),
      listStickerGroups(),
    ]);
    setStickers(items);
    setGroups(groupRows);
  }, []);

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    reload().catch((error) => {
      showAppDialog({ title: '加载失败', message: getErrorMessage(error), tone: 'error' });
    }).finally(() => {
      if (mounted) setLoading(false);
    });
    return () => {
      mounted = false;
      editorRequest.current += 1;
    };
  }, [reload]);

  const groupNameById = new Map(groups.map((group) => [group.id, group.name]));
  const processingById = new Map(progress?.items.map(row => [row.sticker.id, row]));

  const openEditor = useCallback(async (stickerId: string) => {
    const request = ++editorRequest.current;
    try {
      const sticker = await getStickerById(stickerId);
      if (request !== editorRequest.current) return;
      setEditing(sticker);
      setDraftName(sticker.name);
      setDraftDescription(sticker.description ?? '');
      setDraftTags(sticker.tags.join('、'));
      setDraftEmotion(sticker.emotion ?? '');
      setShowErrors(false);
    } catch (error) {
      if (request === editorRequest.current) {
        showAppDialog({ title: '加载表情信息失败', message: getErrorMessage(error), tone: 'error' });
      }
    }
  }, []);

  const closeEditor = useCallback(() => {
    editorRequest.current += 1;
    setEditing(null);
    setPreviewUri(null);
  }, []);

  const handleSaveMetadata = useCallback(async () => {
    if (!editing) return;
    setShowErrors(true);
    if (nameError) return;
    // 识别可能在编辑期间完成，未修改的字段应保留提交时的值。
    const patch: StickerMetadataPatch = {};
    if (draftName !== editing.name) patch.name = draftName;
    if (draftDescription !== (editing.description ?? '')) patch.description = draftDescription;
    if (draftTags !== editing.tags.join('、')) {
      patch.tags = draftTags.split(/[、,，]/).map((tag) => tag.trim()).filter(Boolean);
    }
    if (draftEmotion !== (editing.emotion ?? '')) patch.emotion = draftEmotion;
    if (Object.keys(patch).length === 0) {
      closeEditor();
      return;
    }
    try {
      await editStickerMetadata(editing.id, patch);
      setEditing(current => current === editing ? null : current);
      await reload();
    } catch (error) {
      showAppDialog({ title: '保存失败', message: getErrorMessage(error), tone: 'error' });
    }
  }, [closeEditor, draftDescription, draftEmotion, draftName, draftTags, editing, nameError, reload]);

  const handleDelete = useCallback((sticker: Sticker) => {
    showAppDialog({
      title: '删除表情包',
      message: `确定从收藏库删除「${sticker.name}」吗？历史聊天消息不受影响。`,
      buttons: [
        { text: '取消', style: 'cancel' },
        {
          text: '删除',
          style: 'destructive',
          onPress: () => {
            deleteStickerFromLibrary(sticker.id).then(() => reload()).catch((error) => {
              showAppDialog({ title: '删除失败', message: getErrorMessage(error), tone: 'error' });
            });
          },
        },
      ],
    });
  }, [reload]);

  return (
    <View style={styles.container}>
      {loading ? (
        <Text style={styles.stateText}>正在加载…</Text>
      ) : stickers.length === 0 ? (
        <EmptyState title="还没有表情包" description="可以在「导入表情包」中从本地图片、图床直链、标准 JSON 或离线 ZIP 导入，也可以在聊天输入面板中快捷导入。" />
      ) : (
        <FlatList
          data={stickers}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ paddingHorizontal: theme.spacing.lg, paddingTop: theme.spacing.sm }}
          renderItem={({ item }) => {
            const row = processingById.get(item.id);
            const processing = row && row.sticker.semanticRevision >= item.semanticRevision ? row : undefined;
            const metadata = processing?.sticker ?? item;
            return (
              <ThemedSurface variant="card" nativeGlass={false} style={[styles.card, { marginHorizontal: 0, marginBottom: theme.spacing.sm }]}>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={`编辑「${metadata.name}」`}
                  activeOpacity={0.7}
                  style={[styles.row, { borderBottomWidth: 0 }]}
                  onPress={() => void openEditor(item.id)}
                >
                  <StickerThumbnail sticker={item} style={styles.thumbnail} />
                  <View style={{ flex: 1, marginLeft: theme.spacing.md }}>
                    <Text style={styles.rowTitle} numberOfLines={1}>
                      {metadata.name}
                    </Text>
                    <StickerAnnotationStatus
                      status={metadata.annotationStatus}
                      recognitionEnabled={progress?.recognitionEnabled ?? null}
                      manuallyRequested={processing?.manuallyRequested ?? false}
                      style={styles.rowSubtitle} />
                    <Text style={styles.rowSubtitle} numberOfLines={1}>
                      {[
                        item.groupId ? groupNameById.get(item.groupId) ?? '未知分组' : '未分组',
                        metadata.emotion ?? null,
                        metadata.tags.slice(0, 3).join('、') || null,
                      ].filter(Boolean).join(' · ')}
                    </Text>
                  </View>
                  <TouchableOpacity
                    accessibilityLabel={item.isFavorite ? '取消收藏' : '收藏'}
                    style={styles.rowIconButton}
                    onPress={() => {
                      toggleStickerFavorite(item.id).then(reload).catch((error) => {
                        showAppDialog({ title: '操作失败', message: getErrorMessage(error), tone: 'error' });
                      });
                    }}
                  >
                    <Ionicons
                      name={item.isFavorite ? 'star' : 'star-outline'}
                      size={20}
                      color={theme.colors.text.secondary}
                    />
                  </TouchableOpacity>
                </TouchableOpacity>
              </ThemedSurface>
            );
          }}
        />
      )}

      <ModalSheet
        visible={editing !== null}
        onClose={closeEditor}
        title="编辑表情信息"
      >
        <ScrollView style={styles.editorScroll} keyboardShouldPersistTaps="handled">
          <Text style={styles.hint}>名称必填，其他信息选填。修改含义后，原向量需要更新。</Text>
          <View style={{ paddingHorizontal: theme.spacing.lg }}>
            {editing && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`全屏预览「${editing.name}」`}
                style={{ width: '100%' }}
                onPress={() => {
                  const target = editing;
                  void resolveStickerMedia(target.id)
                    .then(media => setPreviewUri(media.localUri))
                    .catch(() => showAppDialog({ title: '无法预览表情', message: '表情素材暂时不可用', tone: 'error' }));
                }}
              >
                <StickerThumbnail sticker={editing} style={styles.preview} />
              </Pressable>
            )}
            <InputField label="名称（必填）" value={draftName} onChangeText={setDraftName} maxLength={120} error={showErrors ? nameError : undefined} />
            <InputField label="含义/描述（选填）" value={draftDescription} onChangeText={setDraftDescription} multiline autoGrow
              hint={editing?.annotationStatus !== 'ready' ? '修改名称或填写含义即可完成标注。' : undefined} />
            <InputField label="标签（选填，用顿号分隔）" value={draftTags} onChangeText={setDraftTags} />
            <InputField label="情绪（选填）" value={draftEmotion} onChangeText={setDraftEmotion} />
          </View>
        </ScrollView>
        <View style={styles.actionRow}>
          <TouchableOpacity
            accessibilityLabel={`从收藏库删除「${editing?.name ?? ''}」`}
            style={styles.actionButton}
            onPress={() => {
              if (!editing) return;
              const target = editing;
              closeEditor();
              handleDelete(target);
            }}
          >
            <Text style={[styles.actionButtonText, styles.dangerActionText]}>删除</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.actionButton} onPress={closeEditor}>
            <Text style={styles.actionButtonText}>取消</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.actionButton}
            onPress={() => void handleSaveMetadata()}
          >
            <Text style={styles.actionButtonText}>保存</Text>
          </TouchableOpacity>
        </View>
      </ModalSheet>
      <ImageViewerModal visible={previewUri !== null} sources={[{ uri: previewUri ?? '' }]}
        onClose={() => setPreviewUri(null)} />
    </View>
  );
}
