/** 表情包系统稳定页面外壳与首页：安全区、导航栏和内部返回层级由外壳拥有。 */

import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, BackHandler, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { ListItem, ModelPickerModal, NavigationHeader, ToggleDetailRow, showAppDialog, useModelManagementNavigation } from '@shared/ui';
import { ThemedSurface, useTheme } from '@shared/theme';
import {
  listStickerModelCandidates,
  setStickerEmbeddingModel,
  setStickerRecognitionModel,
  setStickerRecognitionEnabled,
  setStickerVectorizationEnabled,
} from '../../application/StickerSystemModels';
import type {
  StickerModelConfigRef,
  StickerModelSelection,
} from '../../domain/StickerSystemConfig';
import { useStickerSystemStyles } from './styles';
import StickerExportScreen from './StickerExportScreen';
import StickerImportScreen from './StickerImportScreen';
import StickerSystemGroupsScreen from './StickerSystemGroupsScreen';
import StickerSystemLibraryScreen from './StickerSystemLibraryScreen';
import { StickerProcessingSummary } from './StickerProcessingSummary';
import { useStickerProcessingProgress } from './useStickerProcessingProgress';

type PickerKind = 'recognition' | 'embedding';

type StickerSystemView = 'system' | 'library' | 'groups' | 'import' | 'export';

interface StickerSystemHomeScreenProps {
  onOpenLibrary: () => void;
  onOpenGroups: () => void;
  onOpenImport: () => void;
  onOpenExport: () => void;
  onOpenProgress: () => void;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 绑定模型的副标题。展示状态来自 application query，与 picker candidate list 无关：
 * 只有当前模型确实存在、连接完整且 capability 匹配时才显示真实模型名称，
 * 其余失效原因（incomplete / deleted / capability 不匹配）统一显示不可用。
 */
function modelSelectionSubtitle(
  selection: StickerModelSelection | undefined,
  modelLabel: string,
): string {
  if (!selection) return '状态读取失败';
  if (selection.status === 'unconfigured') return `选择${modelLabel}`;
  if (selection.status === 'active' && selection.name) return selection.name;
  return '所选模型不可用';
}

export default function StickerSystemScreen({ onBack, onOpenProgress }: { onBack: () => void; onOpenProgress: () => void }) {
  const styles = useStickerSystemStyles();
  const [view, setView] = useState<StickerSystemView>('system');
  const [transferBusy, setTransferBusy] = useState(false);
  const returnToSystem = useCallback(() => setView('system'), []);

  useFocusEffect(useCallback(() => {
    if (view === 'system') return;
    // 内部视图不占导航栈记录；失焦后交还系统返回事件所有权。
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      // 导入导出正在执行时只消费返回事件，避免打断原生保存或分享流程。
      if (transferBusy) return true;
      returnToSystem();
      return true;
    });
    return () => subscription.remove();
  }, [returnToSystem, transferBusy, view]));

  const title = view === 'library' ? '全部表情包'
    : view === 'groups' ? '分组管理'
      : view === 'import' ? '导入表情包'
        : view === 'export' ? '导出表情包' : '表情包系统';

  const handleGoBack = useCallback(() => {
    if (view === 'system') {
      onBack();
      return;
    }
    if (transferBusy) return;
    returnToSystem();
  }, [onBack, returnToSystem, transferBusy, view]);

  // 内部切换只替换内容，保留原生安全区和导航栏，避免重新挂载时的布局跳动。
  return (
    <SafeAreaView style={styles.container} edges={['top', 'left', 'right']}>
      <NavigationHeader
        title={title}
        onGoBack={handleGoBack}
        help={view === 'system' ? { sections: [
          { title: '选择模型', body: '点开关下方的说明可选择或更换模型。选择模型不会打开开关，两项能力可以独立使用。' },
          { title: '视觉识别表情', body: '默认关闭。开启后在 App 前台空闲时逐张识别，切到后台会暂停；手动填写过的内容不会被自动覆盖。关闭后识别与重新识别都会提示先开启。未标注的动态图需手动填写名称，含义选填。' },
          { title: '向量化表情', body: '可为已标注的表情建立索引，只有手填名称也可以。关闭后保留已有索引，搜索只匹配关键词。补齐或重建索引前需开启向量化。' },
          { title: '切换与维护索引', body: '切换模型保留旧向量；切回同一模型版本可继续使用匹配索引，新增项可在处理进度中补齐。没有匹配索引的新模型需手动重建；全部成功后才替换旧索引，失败或取消保留旧数据。' },
          { title: '导入与导出', body: '导入支持本地图片、图床直链、标准 JSON 和离线 ZIP，确认前不会联网，也不会把清单或链接交给模型。导出按全部、按分组或自由多选打包成 ZIP，可保存到文件或唤起系统分享。' },
        ] } : undefined}
      />
      {view === 'library' ? (
        <StickerSystemLibraryScreen />
      ) : view === 'groups' ? (
        <StickerSystemGroupsScreen />
      ) : view === 'import' ? (
        <StickerImportScreen onBusyChange={setTransferBusy} />
      ) : view === 'export' ? (
        <StickerExportScreen onFinished={returnToSystem} onBusyChange={setTransferBusy} />
      ) : (
        <StickerSystemHomeScreen
          onOpenProgress={onOpenProgress}
          onOpenLibrary={() => setView('library')}
          onOpenGroups={() => setView('groups')}
          onOpenImport={() => setView('import')}
          onOpenExport={() => setView('export')}
        />
      )}
    </SafeAreaView>
  );
}

function StickerSystemHomeScreen({
  onOpenLibrary,
  onOpenGroups,
  onOpenImport,
  onOpenExport,
  onOpenProgress,
}: StickerSystemHomeScreenProps) {
  const styles = useStickerSystemStyles();
  const theme = useTheme();
  const { progress: processing, error: processingError, refresh } = useStickerProcessingProgress();
  const manageModels = useModelManagementNavigation();
  const [pickerKind, setPickerKind] = useState<PickerKind | null>(null);
  const [candidates, setCandidates] = useState<StickerModelConfigRef[] | null>(null);
  const [working, setWorking] = useState(false);
  const loading = processing === null && processingError === null;

  useEffect(() => {
    if (processing === null && processingError !== null) {
      showAppDialog({ title: '加载失败', message: processingError, tone: 'error' });
    }
  }, [processing, processingError]);

  useEffect(() => {
    if (!pickerKind) {
      setCandidates(null);
      return;
    }
    // 关闭后再打开另一行时，旧弹窗的候选列表不能覆盖新用途。
    let active = true;
    void listStickerModelCandidates(pickerKind === 'recognition' ? 'ocr' : 'embedding').then(models => {
      if (active) setCandidates(models);
    }).catch(error => {
      if (!active) return;
      setPickerKind(null);
      showAppDialog({ title: '加载失败', message: getErrorMessage(error), tone: 'error' });
    });
    return () => { active = false; };
  }, [pickerKind]);

  const save = async (operation: () => Promise<unknown>) => {
    setWorking(true);
    try {
      await operation();
      await refresh();
    } catch (error) {
      showAppDialog({ title: '保存失败', message: getErrorMessage(error), tone: 'error' });
    } finally {
      setWorking(false);
    }
  };

  const handleSelectModel = (modelConfigId: string | null) => save(async () => {
    const select = pickerKind === 'recognition' ? setStickerRecognitionModel : setStickerEmbeddingModel;
    await select(modelConfigId);
    setPickerKind(null);
  });

  // picker 的选中标记只看当前 picker 对应的那一个绑定，两个 picker 互不干扰。
  const boundModelConfigId = pickerKind === 'recognition'
    ? processing?.recognitionModel.modelConfigId
    : processing?.embeddingModel.modelConfigId;

  return (
    <View style={styles.container}>
      {loading ? (
        <ActivityIndicator style={{ marginTop: 80 }} size="large" />
      ) : (
        <ScrollView showsVerticalScrollIndicator={false}>
          <Text style={styles.sectionTitle}>模型配置</Text>
          <ThemedSurface variant="card" style={styles.card}>
            <ToggleDetailRow title="视觉识别表情" divider
              description={`自动识别图片含义 · ${modelSelectionSubtitle(processing?.recognitionModel, '视觉识别模型')}`}
              detailAccessibilityLabel="选择视觉识别模型"
              onOpenDetail={() => setPickerKind('recognition')}
              value={processing?.recognitionEnabled ?? false} disabled={working || processing === null}
              onValueChange={enabled => void save(() => setStickerRecognitionEnabled(enabled))} />
            <ToggleDetailRow title="向量化表情"
              description={`按含义搜索表情 · ${modelSelectionSubtitle(processing?.embeddingModel, '向量化模型')}`}
              detailAccessibilityLabel="选择向量化模型"
              onOpenDetail={() => setPickerKind('embedding')}
              value={processing?.vectorizationEnabled ?? false} disabled={working || processing === null}
              onValueChange={enabled => void save(() => setStickerVectorizationEnabled(enabled))} />
          </ThemedSurface>
          <Text style={styles.sectionTitle}>处理进度</Text>
          <View style={{ marginHorizontal: theme.spacing.lg }}>
            <StickerProcessingSummary progress={processing} error={processingError} onPress={onOpenProgress} />
          </View>

          <Text style={styles.sectionTitle}>图库与分组</Text>
          <ThemedSurface variant="card" style={styles.card}>
            <ListItem
              title="全部表情包"
              rightContent={<Ionicons name="chevron-forward" size={16} color={theme.colors.text.secondary} />}
              onPress={onOpenLibrary}
            />
            <ListItem
              title="分组管理"
              rightContent={<Ionicons name="chevron-forward" size={16} color={theme.colors.text.secondary} />}
              onPress={onOpenGroups}
            />
          </ThemedSurface>

          <Text style={styles.sectionTitle}>导入与导出</Text>
          <ThemedSurface variant="card" style={styles.card}>
            <ListItem
              title="导入表情包"
              subtitle="本地图片、图床直链、标准 JSON 或离线 ZIP"
              rightContent={<Ionicons name="chevron-forward" size={16} color={theme.colors.text.secondary} />}
              onPress={onOpenImport}
            />
            <ListItem
              title="导出表情包"
              subtitle="全部、按分组或自由多选，保存或分享 ZIP"
              rightContent={<Ionicons name="chevron-forward" size={16} color={theme.colors.text.secondary} />}
              onPress={onOpenExport}
            />
          </ThemedSurface>

          <View style={{ height: 32 }} />
        </ScrollView>
      )}

      <ModelPickerModal visible={pickerKind !== null} onClose={() => setPickerKind(null)}
        title={pickerKind === 'recognition' ? '选择视觉识别模型' : '选择向量化模型'}
        models={candidates ?? []} loading={candidates === null} selectedModel={boundModelConfigId} disabled={working}
        onSelect={id => { void handleSelectModel(id); }} onClear={() => { void handleSelectModel(null); }}
        onManageModels={() => manageModels(pickerKind === 'recognition' ? 'ocr' : 'embedding')}
        emptyText="暂无可选模型，请先到辅助模型中心添加配置。" />
    </View>
  );
}
