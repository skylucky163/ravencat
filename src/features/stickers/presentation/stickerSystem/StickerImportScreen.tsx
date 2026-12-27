/** 表情包导入页：四种来源汇入同一批次，确认前不联网，执行后按真实处理结果统计。 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { FileJson, FolderArchive, Images, Link2 } from 'lucide-react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { File } from 'expo-file-system';
import { copyTextToClipboard } from '@platform/device';
import { InputField, KeyboardAvoidingContainer, ModalSheet, ToggleDetailRow, showAppDialog } from '@shared/ui';
import { ThemedSurface, useTheme } from '@shared/theme';
import { groupImportedStickers } from '../../application/StickerCommands';
import { listStickerGroups } from '../../application/StickerQueries';
import { saveStickerPackExample } from '../../application/StickerPackExport';
import {
  createJsonImportEntries,
  createLinkImportEntries,
  createLocalImageImportEntries,
  readZipImportEntries,
  resolveImportName,
  runStickerImport,
  STICKER_PACK_MANIFEST_BYTES,
  type StickerImportEntry,
  type StickerImportProgress,
  type StickerImportResult,
} from '../../application/StickerPackImport';
import {
  STICKER_PACK_CONVERSION_PROMPT,
  STICKER_PACK_FORMAT_HELP,
  STICKER_PACK_JSON_EXAMPLE,
} from '../../domain/StickerPackFormat';
import type { StickerGroup } from '../../domain/Sticker';
import { useStickerProcessingProgress } from './useStickerProcessingProgress';
import { useStickerTransferStyles } from './stickerTransferStyles';

type SourceKind = 'local' | 'links' | 'json' | 'zip';

const SOURCES = [
  { kind: 'local', label: '本地图片', icon: Images },
  { kind: 'links', label: '图床直链', icon: Link2 },
  { kind: 'json', label: '标准 JSON', icon: FileJson },
  { kind: 'zip', label: '离线 ZIP', icon: FolderArchive },
] as const;

const SELECT_LABELS = { local: '从相册选择', links: '解析直链', json: '选择 JSON 文件', zip: '选择 ZIP 文件' };
const PREVIEW_LIMIT = 12;

function ImportProcessingHint({ addedIds }: { addedIds?: string[] }) {
  const styles = useStickerTransferStyles();
  const { progress, error } = useStickerProcessingProgress();
  if (error) return <Text style={styles.errorText}>读取处理设置失败，{error}</Text>;
  if (!progress) return null;
  const recognition = !progress.recognitionEnabled ? '已关闭，可手动标注'
    : progress.recognitionModel.status !== 'active' ? '模型不可用，请检查设置' : '已开启，仅识别未标注的静态图';
  const embedding = !progress.vectorizationEnabled ? '已关闭'
    : progress.embeddingModel.status !== 'active' ? '模型不可用，请检查设置'
      : progress.embeddingPublished ? '已开启，仅处理已标注的表情'
        : progress.embeddingCanBackfill ? '已开启，可到处理进度补齐索引' : '已开启，需到处理进度重建索引';
  const added = new Set(addedIds);
  const failed = progress.items.filter(item => added.has(item.sticker.id)
    && (item.sticker.annotationStatus === 'failed' || item.vectorStatus === 'failed'));
  return <View style={styles.processingHint}>
    <Text style={styles.hint}>视觉识别 · {recognition}</Text>
    <Text style={styles.hint}>向量化 · {embedding}</Text>
    {failed.length > 0 && <Text style={styles.errorText}>本批有 {failed.length} 张识别或向量化失败，图片已保存，可在「表情处理进度」中重试。</Text>}
  </View>;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function releaseCopies(files: File[]) {
  for (const file of files) {
    try { file.delete(); }
    catch (error) { console.warn('[StickerImport] 选择器暂存清理失败', error); }
  }
}

export default function StickerImportScreen({
  onBusyChange,
}: {
  onBusyChange?: (busy: boolean) => void;
}) {
  const styles = useStickerTransferStyles();
  const theme = useTheme();
  const [source, setSource] = useState<SourceKind>('local');
  const [entries, setEntries] = useState<StickerImportEntry[]>([]);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [linksText, setLinksText] = useState('');
  const [confirmFileNames, setConfirmFileNames] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<StickerImportProgress | null>(null);
  const [result, setResult] = useState<StickerImportResult | null>(null);
  const [picking, setPicking] = useState(false);
  const busy = running || picking;
  const [groups, setGroups] = useState<StickerGroup[]>([]);
  const [groupSheetVisible, setGroupSheetVisible] = useState(false);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [newGroupName, setNewGroupName] = useState('');
  const [grouping, setGrouping] = useState(false);
  const [groupError, setGroupError] = useState<string | null>(null);
  const [groupedInto, setGroupedInto] = useState<{ name: string; count: number } | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [showFormat, setShowFormat] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  // 只持有选择器为本页复制的缓存，原始相册和文档始终由用户管理。
  const selectedFiles = useRef<File[]>([]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      abortRef.current?.abort();
      releaseCopies(selectedFiles.current);
      onBusyChange?.(false);
    };
  }, [onBusyChange]);

  const resetPreview = useCallback(() => {
    releaseCopies(selectedFiles.current);
    selectedFiles.current = [];
    setEntries([]);
    setResult(null);
    setGroupedInto(null);
    setGroupSheetVisible(false);
    setGroupError(null);
    setShowDetails(false);
    setPreviewError(null);
  }, []);

  const handleSelect = useCallback(async () => {
    resetPreview();
    if (source === 'links') {
      try {
        setEntries(createLinkImportEntries(linksText));
      } catch (error) {
        setPreviewError(getErrorMessage(error));
      }
      return;
    }
    setPicking(true);
    onBusyChange?.(true);
    let copies: File[] = [];
    try {
      let next: StickerImportEntry[];
      if (source === 'local') {
        const picked = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['images'], allowsEditing: false, allowsMultipleSelection: true, selectionLimit: 0, quality: 1,
        });
        if (picked.canceled) return;
        copies = picked.assets.map(asset => new File(asset.uri));
        next = createLocalImageImportEntries(picked.assets);
      } else {
        const picked = await DocumentPicker.getDocumentAsync({
          multiple: false, copyToCacheDirectory: true,
          type: source === 'json' ? ['application/json', 'text/plain'] : ['application/zip', 'application/octet-stream'],
        });
        if (picked.canceled) return;
        const file = new File(picked.assets[0].uri);
        copies = [file];
        if (source === 'json') {
          if (file.size > STICKER_PACK_MANIFEST_BYTES) throw new Error('JSON 清单不能超过 2 MiB');
          next = createJsonImportEntries(await file.text());
        } else {
          next = await readZipImportEntries(file.uri);
        }
      }
      if (!mounted.current) return;
      if (source !== 'json') {
        selectedFiles.current = copies;
        copies = [];
      }
      setEntries(next);
    } catch (error) {
      setPreviewError(getErrorMessage(error));
    } finally {
      releaseCopies(copies);
      setPicking(false);
      onBusyChange?.(false);
    }
  }, [linksText, onBusyChange, resetPreview, source]);

  const handleStart = useCallback(async () => {
    if (entries.length === 0 || abortRef.current) return;
    // 开始后缓存归本次任务，离开页面也要等已开始的媒体提交结束再回收。
    let copies = selectedFiles.current;
    selectedFiles.current = [];
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    onBusyChange?.(true);
    setShowDetails(false);
    setGroupError(null);
    setProgress({ total: entries.length, processed: 0, added: 0, duplicated: 0, failed: 0, currentLabel: null });
    try {
      const summary = await runStickerImport(entries, {
        signal: controller.signal,
        previous: result ?? undefined,
        confirmFileNames,
        onProgress: setProgress,
      });
      if (mounted.current) {
        setResult(summary);
        if (!summary.failed && !summary.cancelled) {
          setEntries([]);
          releaseCopies(copies);
          copies = [];
        }
      }
    } catch (error) {
      if (mounted.current) showAppDialog({ title: '导入失败', message: getErrorMessage(error), tone: 'error' });
    } finally {
      if (mounted.current) selectedFiles.current = copies;
      else releaseCopies(copies);
      abortRef.current = null;
      setRunning(false);
      onBusyChange?.(false);
    }
  }, [entries, onBusyChange, result, confirmFileNames]);

  useEffect(() => {
    if (!groupSheetVisible) return;
    let active = true;
    void listStickerGroups().then(rows => {
      if (active) setGroups(rows);
    }).catch(error => {
      if (active) setGroupError('加载分组失败，' + getErrorMessage(error));
    });
    return () => { active = false; };
  }, [groupSheetVisible]);

  const handleConfirmGroup = useCallback(async () => {
    if (grouping || !result) return;
    const target = selectedGroupId
      ? { groupId: selectedGroupId }
      : { newGroupName: newGroupName.trim() };
    if (!selectedGroupId && !newGroupName.trim()) {
      setGroupError('请选择已有分组或填写新分组名称');
      return;
    }
    setGrouping(true);
    setGroupError(null);
    try {
      const group = await groupImportedStickers(result.addedStickerIds.slice(groupedInto?.count ?? 0), target);
      setGroupedInto({ name: group.name, count: result.added });
      setGroupSheetVisible(false);
    } catch (error) {
      // 分组失败保留本批 ID，用户可以重新选择目标。
      setGroupError('分组失败，' + getErrorMessage(error) + '。可重新选择分组。');
    } finally {
      setGrouping(false);
    }
  }, [groupedInto, grouping, newGroupName, result, selectedGroupId]);

  const closeGroup = () => {
    if (grouping) return;
    setGroupSheetVisible(false);
    setGroupError(null);
  };
  const resultTitle = result?.cancelled ? '导入已暂停' : result?.failed
    ? result.added || result.duplicated ? '部分导入失败' : '导入失败'
    : result?.added ? '导入成功' : '导入完成';
  const hasPreview = entries.length > 0;
  const selectLabel = hasPreview ? source === 'links' ? '重新解析' : '重新选择' : SELECT_LABELS[source];

  return (
    <KeyboardAvoidingContainer style={styles.container}>
      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        {!running && <>
          <Text style={styles.sectionTitle}>选择导入方式</Text>
          <View style={styles.chipRow}>
            {SOURCES.map(({ kind, label, icon: Icon }) => (
              <TouchableOpacity key={kind} accessibilityRole="button" accessibilityState={{ selected: source === kind }}
                style={[styles.sourceButton, source === kind && styles.chipActive]} disabled={busy}
                onPress={() => { if (source !== kind) { resetPreview(); setSource(kind); } }}>
                <Icon size={19} color={source === kind ? theme.colors.brand.primary : theme.colors.text.secondary} />
                <Text style={[styles.sourceLabel, source === kind && styles.chipTextActive]}>{label}</Text>
              </TouchableOpacity>
            ))}
          </View>

          <ThemedSurface variant="card" style={[styles.card, styles.sourceCard]}>
            {source === 'links' ? (
              <InputField label="每行一条，按「表情包名 链接」填写" value={linksText}
                onChangeText={text => { resetPreview(); setLinksText(text); }}
                multiline numberOfLines={4} autoCapitalize="none" autoCorrect={false}
                placeholder="抱抱猫 想要一个拥抱 https://example.com/hug.gif"
                hint="也可写「表情包名 含义 链接」。名称不含空格，含义可含空格。手填名称即跳过识别。仅支持 HTTPS 图片直链，确认后下载。" />
            ) : source === 'local' ? <>
              <Text style={styles.sourceDescription}>可多选照片和截图，每张最多 50 MiB。超限静态图自动等比缩小，原图不变。动图保留全部帧，最长边需在 2048 像素以内，最多 5 MiB。</Text>
              <ToggleDetailRow title="直接用文件名标注" description="去掉扩展名后用作名称，跳过识别。截图编号等随机名称建议关闭。"
                value={confirmFileNames} disabled={busy} onValueChange={setConfirmFileNames} />
            </> : source === 'zip' ? (
              <Text style={styles.sourceDescription}>把 JPG、PNG、GIF 或 WebP 图片直接压成 ZIP 即可，也可以包含文件夹。导入 RavenCat 导出的 ZIP 时，会按根目录的 stickers.json 恢复名称和含义。图片从压缩包读取，无需下载。</Text>
            ) : (
              <Text style={styles.sourceDescription}>选择含有 HTTPS 图片直链的 JSON 清单。每张图可分别填写 name（名称）和 description（含义）。缺少名称时用包名和序号显示。确认导入后才下载图片。</Text>
            )}
            <View style={styles.actionRow}>
              <TouchableOpacity accessibilityRole="button" disabled={busy} onPress={() => { void handleSelect(); }}
                style={[styles.actionButton, !hasPreview && styles.actionButtonPrimary, busy && styles.actionButtonDisabled]}>
                <Text style={[styles.actionButtonText, !hasPreview && styles.actionButtonTextPrimary]}>
                  {picking ? '读取中…' : selectLabel}
                </Text>
              </TouchableOpacity>
              {hasPreview && <TouchableOpacity accessibilityRole="button" accessibilityLabel="开始导入"
                style={[styles.actionButton, styles.actionButtonPrimary]} disabled={busy} onPress={() => { void handleStart(); }}>
                <Text style={[styles.actionButtonText, styles.actionButtonTextPrimary]}>开始导入（{entries.length}）</Text>
              </TouchableOpacity>}
            </View>
          </ThemedSurface>
          {!result && <ImportProcessingHint />}
        </>}

        {previewError ? <Text style={styles.errorText}>{previewError}</Text> : null}

        {running && progress ? (
          <View style={{ marginTop: theme.spacing.md }}>
            <ActivityIndicator size="small" />
            <Text style={styles.stateText}>
              已处理 {progress.processed} / {progress.total} · 新增 {progress.added} · 重复 {progress.duplicated} · 失败 {progress.failed}
            </Text>
            {progress.currentLabel ? <Text style={styles.hint}>正在处理：{progress.currentLabel}</Text> : null}
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="取消导入"
              style={styles.actionButton}
              onPress={() => abortRef.current?.abort()}
            >
              <Text style={styles.actionButtonText}>取消</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {hasPreview && !running ? (
          <>
            <Text style={styles.sectionTitle}>待导入 {entries.length} 项</Text>
            <ThemedSurface variant="card" style={styles.card}>
              {entries.slice(0, PREVIEW_LIMIT).map((entry, index) => (
                <View key={`${entry.label}-${index}`} style={styles.previewRow}>
                  {entry.source.kind === 'local' ? (
                    <Image source={{ uri: entry.source.uri }} style={styles.thumbnail} resizeMode="contain" />
                  ) : null}
                  <View style={styles.previewInfo}>
                    <Text style={styles.previewLabel} numberOfLines={1}>{entry.label}</Text>
                    {entry.description && <Text style={styles.hint} numberOfLines={2}>{entry.description}</Text>}
                  </View>
                  <Text style={styles.previewMeta}>
                    {resolveImportName(entry, confirmFileNames) || entry.description
                      ? '跳过识别' : entry.tags?.length || entry.emotion ? '待手填' : '未标注'}
                  </Text>
                </View>
              ))}
              {entries.length > PREVIEW_LIMIT ? (
                <Text style={styles.helpText}>仅预览前 {PREVIEW_LIMIT} 项，其余 {entries.length - PREVIEW_LIMIT} 项同样会导入。</Text>
              ) : null}
            </ThemedSurface>
          </>
        ) : null}

        {source === 'json' && !running && <>
          <TouchableOpacity accessibilityRole="button" onPress={() => setShowFormat(value => !value)}>
            <Text style={styles.sectionTitle}>{showFormat ? '收起格式说明' : '查看 JSON 格式说明'}</Text>
          </TouchableOpacity>
          {showFormat && <ThemedSurface variant="card" style={styles.card}>
            <Text style={styles.helpText}>{STICKER_PACK_FORMAT_HELP}</Text>
          </ThemedSurface>}
          <View style={styles.actionRow}>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="复制标准模板"
              style={styles.actionButton}
              onPress={() => {
                copyTextToClipboard(STICKER_PACK_JSON_EXAMPLE);
                showAppDialog({ title: '已复制', message: '标准 JSON 模板已复制到剪贴板', tone: 'success' });
              }}
            >
              <Text style={styles.actionButtonText}>复制标准模板</Text>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="保存示例 JSON"
              style={styles.actionButton}
              onPress={() => {
                void saveStickerPackExample().then((outcome) => {
                  showAppDialog({
                    title: outcome === 'saved' ? '已保存' : '已取消',
                    message: outcome === 'saved' ? '示例 JSON 已保存，可替换占位网址后导入' : '未保存示例文件',
                    tone: outcome === 'saved' ? 'success' : 'info',
                  });
                }).catch((error) => {
                  showAppDialog({ title: '保存失败', message: getErrorMessage(error), tone: 'error' });
                });
              }}
            >
              <Text style={styles.actionButtonText}>保存示例 JSON</Text>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="复制 AI 转换提示词"
              style={styles.actionButton}
              onPress={() => {
                copyTextToClipboard(STICKER_PACK_CONVERSION_PROMPT);
                showAppDialog({ title: '已复制', message: '转换提示词已复制到剪贴板，由你自己决定是否交给外部 AI', tone: 'success' });
              }}
            >
              <Text style={styles.actionButtonText}>复制 AI 转换提示词</Text>
            </TouchableOpacity>
          </View>
        </>}
      </ScrollView>

      <ModalSheet visible={result !== null && !running} onClose={groupSheetVisible ? closeGroup : resetPreview}
        title={groupSheetVisible ? '选择分组' : resultTitle}>
        {groupSheetVisible ? (
          <>
            <ScrollView style={styles.sheetScroll} keyboardShouldPersistTaps="handled">
              {groups.length === 0 ? <Text style={styles.stateText}>还没有分组，可以直接新建。</Text> : null}
              {groups.map((group) => (
                <TouchableOpacity
                  disabled={grouping}
                  key={group.id}
                  accessibilityRole="button"
                  accessibilityLabel={`选择分组：${group.name}`}
                  style={[styles.groupItem, selectedGroupId === group.id && styles.groupItemActive]}
                  onPress={() => { setSelectedGroupId(group.id); setNewGroupName(''); }}
                >
                  <Text style={styles.groupItemText}>{group.name}</Text>
                  {selectedGroupId === group.id ? <Text style={styles.chipTextActive}>已选</Text> : null}
                </TouchableOpacity>
              ))}
              <View style={{ paddingHorizontal: theme.spacing.lg, marginTop: theme.spacing.md }}>
                <InputField
                  editable={!grouping}
                  label="或新建分组"
                  value={newGroupName}
                  maxLength={80}
                  onChangeText={(text) => { setNewGroupName(text); if (text.trim()) setSelectedGroupId(null); }}
                />
              </View>
              {groupError ? <Text style={styles.errorText}>{groupError}</Text> : null}
            </ScrollView>
            <View style={[styles.actionRow, { paddingHorizontal: theme.spacing.lg }]}>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="取消分组"
                disabled={grouping}
                style={styles.actionButton}
                onPress={closeGroup}
              >
                <Text style={styles.actionButtonText}>取消</Text>
              </TouchableOpacity>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="确认分组"
                style={[styles.actionButton, styles.actionButtonPrimary, grouping && styles.actionButtonDisabled]}
                disabled={grouping}
                onPress={() => { void handleConfirmGroup(); }}
              >
                <Text style={[styles.actionButtonText, styles.actionButtonTextPrimary]}>{grouping ? '处理中…' : '确认'}</Text>
              </TouchableOpacity>
            </View>
          </>
        ) : result && !running ? (
          <>
            <ScrollView style={styles.sheetScroll}>
              <Text style={styles.resultLine}>
                新增 {result.added} · 重复 {result.duplicated} · 失败 {result.failed}
              </Text>
              {result.added > 0 && <>
                <Text style={styles.resultLine}>导入时已标注 {result.annotation.ready} · 未识别 {result.annotation.pending} · 待手填 {result.annotation.manualRequired}</Text>
                <ImportProcessingHint addedIds={result.addedStickerIds} />
                <Text style={styles.resultLine}>手填名称或含义会跳过识别。可到「表情处理进度」查看后续结果、重试或手动填写。</Text>
              </>}
              {result.cancelled && <Text style={styles.resultLine}>已导入的图片保留，未处理 {result.total - result.added - result.duplicated - result.failed} 张。</Text>}
              {groupedInto && <Text style={styles.resultLine}>已移入分组「{groupedInto.name}」</Text>}
              {result.items.map((item, index) => item.status === 'failed' ? (
                <Text key={index} selectable style={styles.failureLine}>{item.label} · {item.reason}</Text>
              ) : null)}
              {result.added + result.duplicated > 0 && (
                <TouchableOpacity accessibilityRole="button" onPress={() => setShowDetails(value => !value)}>
                  <Text style={[styles.helpText, styles.chipTextActive]}>{showDetails ? '收起明细' : '查看新增和重复项'}</Text>
                </TouchableOpacity>
              )}
              {showDetails && result.items.map((item, index) => item.status === 'added' || item.status === 'duplicated' ? (
                <Text key={index} style={styles.resultLine}>{item.status === 'added' ? '新增' : '重复'} · {item.label}</Text>
              ) : null)}
              {groupError ? <Text style={styles.errorText}>{groupError}</Text> : null}
            </ScrollView>
            <View style={[styles.actionRow, { paddingHorizontal: theme.spacing.md, paddingBottom: theme.spacing.md }]}>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="完成"
                style={styles.actionButton}
                onPress={resetPreview}
              >
                <Text style={styles.actionButtonText}>完成</Text>
              </TouchableOpacity>
              {(result.failed > 0 || result.cancelled) && (
                <TouchableOpacity accessibilityRole="button" style={[styles.actionButton, styles.actionButtonPrimary]}
                  onPress={() => { void handleStart(); }}>
                  <Text style={[styles.actionButtonText, styles.actionButtonTextPrimary]}>{result.cancelled ? '继续导入' : '重试失败项'}</Text>
                </TouchableOpacity>
              )}
              {result.added > (groupedInto?.count ?? 0) ? (
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="选择分组"
                  style={[styles.actionButton, !result.failed && !result.cancelled && styles.actionButtonPrimary]}
                  onPress={() => {
                    setSelectedGroupId(null);
                    setNewGroupName('');
                    setGroupError(null);
                    setGroupSheetVisible(true);
                  }}
                >
                  <Text style={[styles.actionButtonText, !result.failed && !result.cancelled && styles.actionButtonTextPrimary]}>
                    {groupedInto ? '为新增项分组' : '选择分组'}
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </>
        ) : null}
      </ModalSheet>
    </KeyboardAvoidingContainer>
  );
}
