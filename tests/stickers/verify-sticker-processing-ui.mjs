/** 处理进度的可见状态与用户恢复操作，使用真实 React 生命周期验证。 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { loadTypeScriptModule } from '../helpers/load-typescript-module.mjs';

const require = createRequire(import.meta.url);
const React = require('react');
const { act, create } = require('react-test-renderer');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
function load(file, dependencies) {
  return loadTypeScriptModule(file, { react: { ...React, default: React }, 'react/jsx-runtime': require('react/jsx-runtime'), ...dependencies });
}
const native = Object.fromEntries(['View', 'Text', 'Pressable', 'TouchableOpacity', 'Image', 'ActivityIndicator', 'ScrollView'].map(name => [name, name]));
native.FlatList = function TestFlatList({ data, renderItem, ListHeaderComponent, ListEmptyComponent }) {
  return React.createElement('List', {},
    ListHeaderComponent, ...data.map(item => React.createElement(React.Fragment, { key: item.sticker ? item.sticker.id : item.id }, renderItem({ item }))),
    data.length === 0 ? ListEmptyComponent : null);
};
const calls = [];
const dialogs = [];
const row = (id, status, vectorStatus, error = null) => ({
  sticker: { id, mediaAssetId: id, name: id, annotationStatus: status, annotationError: status === 'failed' ? '识别服务报错' : null,
    description: null, tags: [], emotion: null, isAnimated: status === 'manual_required' },
  annotationStartedAt: null, manuallyRequested: false, vectorStatus, hasEmbedding: vectorStatus === 'ready', embeddingError: error,
});
const progress = { items: [row('排队猫', 'pending', 'waiting_annotation'), row('失败猫', 'failed', 'waiting_annotation'),
  row('可用猫', 'ready', 'failed', '向量服务报错'), row('动态猫', 'manual_required', 'waiting_annotation'), row('成功猫', 'ready', 'ready')],
  recognitionModel: { status: 'active' }, embeddingModel: { status: 'active' }, recognitionEnabled: true, vectorizationEnabled: true,
  embeddingPublished: true, embeddingCanBackfill: true, embeddingActivity: null };
const ui = {
  NavigationHeader: 'Header', InputField: 'Input', KeyboardAvoidingContainer: 'KeyboardContainer',
  ModalSheet: ({ visible, children }) => visible ? React.createElement('Sheet', {}, children) : null,
  showAppDialog: value => dialogs.push(value),
};
const stickerConfig = load('src/features/stickers/domain/StickerSystemConfig.ts');
const commands = {
  retryStickerAnnotation: async id => {
    if (!progress.recognitionEnabled) throw new stickerConfig.StickerCapabilityDisabledError('recognition');
    calls.push(['recognize', id]);
  },
  editStickerMetadata: async (id, metadata) => { calls.push(['manual', id, metadata]); },
};
const annotationStatusModule = load('src/features/stickers/presentation/stickerSystem/StickerAnnotationStatus.tsx', { 'react-native': native });
let rebuildSignal;
let rejectRebuild;
const Screen = load('src/features/stickers/presentation/stickerSystem/StickerProcessingScreen.tsx', {
  'react-native': native, 'react-native-safe-area-context': { SafeAreaView: 'SafeArea' },
  'expo-router': { useFocusEffect: callback => React.useEffect(callback, [callback]) },
  '@shared/theme': { ThemedSurface: 'Surface' }, '@shared/ui': ui,
  '../../application/StickerCommands': commands,
  '../../domain/StickerSystemConfig': stickerConfig,
  '../../application/StickerQueries': { resolveStickerMedia: async id => ({ localUri: `file:///${id}.png` }) },
  '../../application/StickerEmbeddings': {
    backfillMissingStickerEmbeddings: async id => {
      if (!progress.vectorizationEnabled) throw new stickerConfig.StickerCapabilityDisabledError('vectorization');
      calls.push(['embed', id]);
    },
    rebuildStickerEmbeddingIndex: signal => new Promise((resolve, reject) => { rebuildSignal = signal; rejectRebuild = reject; }),
  },
  './useStickerProcessingProgress': { useStickerProcessingProgress: () => ({ progress, error: null }) },
  './processingStyles': { useStickerProcessingStyles: () => ({}) },
  './StickerAnnotationStatus': annotationStatusModule,
  './StickerThumbnail': { StickerThumbnail: 'Thumbnail' },
}).default;
let renderer;
await act(async () => { renderer = create(React.createElement(Screen, { onBack() {} })); });
const text = node => typeof node === 'string' || typeof node === 'number' ? String(node)
  : Array.isArray(node) ? node.map(text).join('') : node ? text(node.children) : '';
const visible = () => text(renderer.toJSON());
const press = async label => {
  const target = renderer.root.findAllByType('TouchableOpacity').find(node => text(node.toJSON ? node.toJSON() : node.children) === label);
  assert.ok(target, `应展示操作：${label}`);
  assert.notEqual(target.props.disabled, true);
  await act(async () => { await target.props.onPress(); });
};
const open = async name => {
  const target = renderer.root.findAllByType('TouchableOpacity').find(node => text(node.children).startsWith(name));
  assert.ok(target, `应展示表情：${name}`);
  await act(async () => { target.props.onPress(); });
};
assert.match(visible(), /排队中/);
assert.ok(!visible().includes('成功猫'), '进度列表不展示已成功的表情');
assert.match(visible(), /向量化失败 · 不影响发送/);
await open('失败猫');
assert.match(visible(), /识别服务报错/);
await press('重新识别');
assert.deepEqual(calls.pop(), ['recognize', '失败猫']);
await press('手动标注');
const description = renderer.root.findAllByType('Input').find(node => node.props.label.startsWith('含义与使用语境'));
const manualName = renderer.root.findAllByType('Input').find(node => node.props.label.startsWith('名称'));
const beforeMissingFields = calls.length;
assert.match(description.props.label, /选填/);
await act(async () => { manualName.props.onChangeText('   '); description.props.onChangeText('猫猫表达安慰'); });
await press('确认标注');
assert.equal(calls.length, beforeMissingFields, '只有空白的名称不能提交');
assert.match(manualName.props.error, /请填写/);
await act(async () => { manualName.props.onChangeText('失败猫'); });
await act(async () => { description.props.onChangeText(''); });
await press('确认标注');
assert.equal(calls.at(-1)[2].name, '失败猫');
assert.equal(calls.at(-1)[2].description, '');
await open('可用猫');
assert.match(visible(), /向量服务报错/);
await press('补齐此张向量');
assert.deepEqual(calls.pop(), ['embed', '可用猫']);
await open('动态猫');
assert.equal(renderer.root.findAllByType('Sheet')[0].findAllByType('TouchableOpacity').some(node => text(node.children) === '重新识别'), false,
  '动态图只提供手动标注，不进入静态识别队列');
await press('重建全部索引');
await act(async () => { dialogs.at(-1).buttons.find(button => button.text === '重建').onPress(); });
assert.equal(rebuildSignal.aborted, false);
await act(async () => { renderer.unmount(); });
assert.equal(rebuildSignal.aborted, true, '页面失焦释放本页发起的重建请求');
await act(async () => { rejectRebuild(new Error('已取消')); });
progress.recognitionEnabled = false;
progress.vectorizationEnabled = false;
progress.embeddingCanBackfill = false;
progress.embeddingModel.status = 'unconfigured';
await act(async () => { renderer = create(React.createElement(Screen, { onBack() {} })); });
assert.match(visible(), /视觉识别已关闭/);
assert.doesNotMatch(visible(), /排队中|剩余 \d+|排队 \d+/, '详情页关闭时也不展示自动队列');
assert.match(visible(), /向量化已关闭/);
const expectEnableHint = async (label, capability) => {
  const before = dialogs.length;
  await press(label);
  assert.equal(dialogs.length, before + 1);
  assert.ok(dialogs.at(-1).message.includes(`开启「${capability}」`), `${label}应直接提示开启对应能力`);
};
await expectEnableHint('补齐索引', '向量化表情');
await expectEnableHint('重建全部索引', '向量化表情');
await open('失败猫');
await expectEnableHint('重新识别', '视觉识别表情');
await open('排队猫');
await expectEnableHint('识别此张', '视觉识别表情');
await open('可用猫');
await expectEnableHint('补齐此张向量', '向量化表情');
await act(async () => { renderer.unmount(); });
progress.recognitionEnabled = true;
progress.vectorizationEnabled = true;
progress.embeddingModel.status = 'active';

const originalItems = progress.items;
progress.items = [row('待重建猫', 'ready', 'pending_rebuild')];
progress.embeddingCanBackfill = false;
await act(async () => { renderer = create(React.createElement(Screen, { onBack() {} })); });
assert.match(visible(), /有效 0 \/ 1 张 · 待建立 1 张/);
assert.match(visible(), /待重建猫/);
assert.doesNotMatch(visible(), /当前没有待处理项/, '待手动重建的表情也应出现在处理明细中');
await act(async () => { renderer.unmount(); });
progress.items = originalItems;
progress.embeddingCanBackfill = true;

let navigated = 0;
const { StickerProcessingSummary } = load('src/features/stickers/presentation/stickerSystem/StickerProcessingSummary.tsx', {
  'react-native': native, 'lucide-react-native': { ChevronRight: 'Chevron' },
  '@shared/theme': { ThemedSurface: 'Surface', useTheme: () => ({ colors: { brand: { primary: 'blue' }, text: { secondary: 'gray' } } }) },
  './processingStyles': { useStickerProcessingStyles: () => ({}) },
});
await act(async () => { renderer = create(React.createElement(StickerProcessingSummary, { progress, error: null,
  compact: true, onPress: () => navigated++ })); });
assert.match(visible(), /等待识别 · 剩余 1 张/);
await act(async () => { renderer.root.findByType('TouchableOpacity').props.onPress(); });
assert.equal(navigated, 1, '轻量摘要触发宿主提供的共用详情导航');
const disabledProgress = { ...progress, recognitionEnabled: false };
for (const compact of [true, false]) {
  await act(async () => { renderer.update(React.createElement(StickerProcessingSummary, {
    progress: disabledProgress, error: null, compact, onPress() {},
  })); });
  assert.match(visible(), /视觉识别已关闭/);
  assert.doesNotMatch(visible(), /剩余|排队|已完成/, '关闭状态不显示自动队列数量');
}
await act(async () => { renderer.update(React.createElement(StickerProcessingSummary, {
  progress: { ...disabledProgress, items: disabledProgress.items.map(item => item.sticker.annotationStatus === 'pending'
    ? { ...item, manuallyRequested: true } : item) }, error: null, onPress() {},
})); });
assert.match(visible(), /视觉识别已关闭/);
assert.match(visible(), /手动单张待处理 1 张/, '关闭时仍区分显式单张任务');
const allRecognized = { ...progress, items: Array.from({ length: 40 }, (_, index) =>
  row(`已识别猫${index}`, 'ready', index === 39 ? 'pending' : 'ready')) };
for (const compact of [true, false]) {
  const renderSummary = async nextProgress => {
    await act(async () => { renderer.update(React.createElement(StickerProcessingSummary, {
      progress: nextProgress, error: null, compact, onPress() {},
    })); });
  };
  await renderSummary(allRecognized);
  assert.match(visible(), /识别：识别完成.*40 \/ 40/);
  assert.match(visible(), /语义索引：有效 39 \/ 40 张 · 待建立 1 张/,
    '首页与聊天摘要同时显示识别完成和缺失索引，不能用识别完成代表全部处理完成');
  await renderSummary({ ...allRecognized, embeddingActivity: {
    kind: 'automatic', stickerIds: ['已识别猫39'], startedAt: '2026-11-02T00:00:00Z', completed: 0, total: 1,
  } });
  assert.match(visible(), /语义索引：有效 39 \/ 40 张 · 向量化中 · 当前 1 张/);
  await renderSummary({ ...allRecognized, embeddingCanBackfill: false,
    items: allRecognized.items.map(item => ({ ...item, hasEmbedding: false, vectorStatus: 'pending_rebuild' })) });
  assert.match(visible(), /语义索引：有效 0 \/ 40 张 · 待手动重建/);
  await renderSummary({ ...allRecognized, items: allRecognized.items.map((item, index) => index === 39
    ? { ...item, vectorStatus: 'failed', embeddingError: '向量服务报错' } : item) });
  assert.match(visible(), /1 张向量化失败，需手动补齐或重建/);
  await renderSummary({ ...allRecognized, embeddingModel: { status: 'unconfigured' },
    items: allRecognized.items.map(item => ({ ...item, hasEmbedding: false, vectorStatus: 'unconfigured' })) });
  assert.match(visible(), /语义索引：有效 0 \/ 40 张 · 未启用，使用关键词搜索/);
  await renderSummary({ ...allRecognized, embeddingModel: { status: 'incomplete' },
    items: allRecognized.items.map(item => ({ ...item, hasEmbedding: false, vectorStatus: 'unavailable' })) });
  assert.match(visible(), /语义索引：有效 0 \/ 40 张 · 向量模型不可用/);
  const fullyIndexed = { ...allRecognized, items: allRecognized.items.map(item =>
    ({ ...item, hasEmbedding: true, vectorStatus: 'ready' })) };
  await renderSummary(fullyIndexed);
  assert.match(visible(), /语义索引：有效 40 \/ 40 张 · 已齐全/);
  await renderSummary({ ...fullyIndexed, embeddingActivity: {
    kind: 'rebuild', stickerIds: [], startedAt: '2026-11-02T00:00:00Z', completed: 10, total: 40,
  } });
  assert.match(visible(), /语义索引：有效 40 \/ 40 张 · 重建中 10 \/ 40/,
    '旧索引仍然有效时也应显示正在进行的重建');
  await renderSummary({ ...allRecognized, recognitionEnabled: false });
  assert.match(visible(), /视觉识别已关闭/);
  assert.match(visible(), /语义索引：有效 39 \/ 40 张 · 待建立 1 张/,
    '自动识别开关不隐藏独立的向量化进度');
}
await act(async () => { renderer.unmount(); });
const homeConfig = { recognitionEnabled: false, vectorizationEnabled: false, recognitionModelConfigId: 'vision', embeddingModelConfigId: 'embedding' };
let homeProgressReads = 0;
let homeLoadError = null;
let homeSaveError = null;
let homeProcessingListener = null;
let homeAppStateListener = null;
let homeProgressGate = null;
const getHomeProgress = async () => {
  homeProgressReads += 1;
  if (homeLoadError) throw homeLoadError;
  if (homeProgressGate) await homeProgressGate;
  return {
    ...progress,
    recognitionEnabled: homeConfig.recognitionEnabled,
    vectorizationEnabled: homeConfig.vectorizationEnabled,
    recognitionModel: homeConfig.recognitionModelConfigId ? {
      status: 'active', modelConfigId: homeConfig.recognitionModelConfigId,
      name: homeConfig.recognitionModelConfigId === 'vision-next' ? '新视觉模型' : '视觉模型', model: 'vision-model',
    } : { status: 'unconfigured', modelConfigId: null, name: null, model: null },
    embeddingModel: { ...progress.embeddingModel, modelConfigId: homeConfig.embeddingModelConfigId,
      name: homeConfig.embeddingModelConfigId === 'embedding-next' ? '新向量模型' : '向量模型' },
  };
};
const notifyHomeProgress = () => homeProcessingListener?.();
const homeProgressHook = load('src/features/stickers/presentation/stickerSystem/useStickerProcessingProgress.ts', {
  'react-native': { AppState: { addEventListener: (_event, listener) => {
    homeAppStateListener = listener;
    return { remove: () => { homeAppStateListener = null; } };
  } } },
  'expo-router': { useFocusEffect: callback => React.useEffect(callback, [callback]) },
  '../../application/StickerProcessing': { getStickerProcessingProgress: getHomeProgress },
  '../../application/StickerProcessingSignal': { subscribeStickerProcessingChanged: listener => {
    homeProcessingListener = listener;
    return () => { homeProcessingListener = null; };
  } },
});
const homeBackHandler = { handler: null };
let homeImportBusy = false;
const ToggleDetailRow = load('src/shared/ui/ToggleDetailRow.tsx', {
  'react-native': native, '@expo/vector-icons': { Ionicons: 'Icon' },
  '@shared/theme': { useThemedStyles: () => ({}), useTheme: () => ({ colors: { text: { tertiary: 'gray' } } }) },
  './ToggleField': { default: 'Toggle' },
}).default;
const Home = load('src/features/stickers/presentation/stickerSystem/StickerSystemScreen.tsx', {
  'react-native': { ...native, ScrollView: 'Scroll', BackHandler: { addEventListener: (_event, handler) => {
    homeBackHandler.handler = handler;
    return { remove: () => { homeBackHandler.handler = null; } };
  } } }, 'react-native-safe-area-context': { SafeAreaView: 'SafeArea' },
  'expo-router': { useFocusEffect: callback => React.useEffect(callback, [callback]) },
  '@expo/vector-icons': { Ionicons: 'Icon' },
  '@shared/ui': { ...ui, ListItem: 'ListItem', ModelPickerModal: 'ModelPicker', ToggleDetailRow, useModelManagementNavigation: () => kind => calls.push(['manage', kind]) },
  '@shared/theme': { ThemedSurface: 'Surface', useTheme: () => ({ spacing: { lg: 16 }, colors: { text: { secondary: 'gray' } } }) },
  '../../application/StickerSystemModels': {
    listStickerModelCandidates: async kind => kind === 'ocr'
      ? [{ id: 'vision-next', name: '新视觉模型' }] : [{ id: 'embedding-next', name: '新向量模型' }],
    setStickerRecognitionEnabled: async enabled => {
      calls.push(['recognition', enabled]);
      if (homeSaveError) throw homeSaveError;
      homeConfig.recognitionEnabled = enabled;
      notifyHomeProgress();
    },
    setStickerVectorizationEnabled: async enabled => {
      calls.push(['vectorization', enabled]);
      if (homeSaveError) throw homeSaveError;
      homeConfig.vectorizationEnabled = enabled;
      notifyHomeProgress();
    },
    setStickerRecognitionModel: async id => {
      if (homeSaveError) throw homeSaveError;
      homeConfig.recognitionModelConfigId = id;
      notifyHomeProgress();
    },
    setStickerEmbeddingModel: async id => {
      if (homeSaveError) throw homeSaveError;
      homeConfig.embeddingModelConfigId = id;
      notifyHomeProgress();
    },
  },
  './styles': { useStickerSystemStyles: () => ({}) }, './StickerSystemGroupsScreen': { default: 'Groups' },
  './StickerSystemLibraryScreen': { default: 'Library' }, './StickerProcessingSummary': { StickerProcessingSummary },
  './StickerImportScreen': { __esModule: true, default: function ImportStub({ onBusyChange }) {
    React.useEffect(() => { onBusyChange?.(homeImportBusy); }, [onBusyChange]);
    return React.createElement('ImportScreen', {});
  } },
  './StickerExportScreen': { __esModule: true, default: 'ExportScreen' },
  './useStickerProcessingProgress': homeProgressHook,
}).default;
const homeToggle = title => renderer.root.findByProps({ label: title });
const homeModelItem = title => renderer.root.findByProps({ accessibilityLabel: `选择${title}` });
await act(async () => { renderer = create(React.createElement(Home, { onBack() {}, onOpenProgress() {} })); });
assert.equal(homeProgressReads, 1, '首页初次加载只读取进度快照，不再单独查询配置与模型选择');
assert.equal(homeToggle('视觉识别表情').props.value, false);
for (const [title, id] of [['视觉识别模型', 'vision'], ['向量化模型', 'embedding']]) {
  await act(async () => { homeModelItem(title).props.onPress(); });
  const picker = renderer.root.findByType('ModelPicker');
  assert.equal(picker.props.visible, true);
  assert.equal(picker.props.selectedModel, id);
  assert.equal(picker.props.title, `选择${title}`);
  assert.equal(picker.props.models[0].id, `${id}-next`);
  await act(async () => {
    if (id === 'embedding') picker.props.onSelect('embedding-next');
    else picker.props.onClose();
  });
}
assert.match(text(homeModelItem('向量化模型').children), /新向量模型/);
assert.equal(homeToggle('视觉识别表情').props.value, false);
assert.equal(homeToggle('向量化表情').props.value, false, '点说明行并保存模型不会打开开关');
let releaseHomeProgress;
const beforeCoalescedReads = homeProgressReads;
homeProgressGate = new Promise(resolve => { releaseHomeProgress = resolve; });
homeConfig.recognitionEnabled = true;
homeProcessingListener();
homeConfig.recognitionEnabled = false;
homeProcessingListener();
homeProgressGate = null;
await act(async () => { releaseHomeProgress(); });
assert.equal(homeProgressReads, beforeCoalescedReads + 2, '读取期间的变更只补一次尾随读取');
assert.equal(homeToggle('视觉识别表情').props.value, false, '迟到的旧快照不能覆盖较新的事实');
homeConfig.recognitionEnabled = false;
await act(async () => { homeAppStateListener('active'); });
assert.equal(homeToggle('视觉识别表情').props.value, false, '回前台刷新首页配置和处理进度');
const beforeSaveReads = homeProgressReads;
await act(async () => { homeToggle('视觉识别表情').props.onValueChange(true); });
assert.equal(homeToggle('视觉识别表情').props.value, true);
assert.equal(homeProgressReads, beforeSaveReads + 1, '保存通知与显式等待共享同一次刷新');
assert.deepEqual(calls.pop(), ['recognition', true], '首页开关通过业务命令保存');
await act(async () => { homeToggle('向量化表情').props.onValueChange(true); });
assert.equal(homeToggle('向量化表情').props.value, true);
assert.deepEqual(calls.pop(), ['vectorization', true], '向量化开关独立保存');

homeSaveError = new Error('模拟保存失败');
await act(async () => { homeToggle('视觉识别表情').props.onValueChange(false); });
assert.equal(homeToggle('视觉识别表情').props.value, true, '保存失败保留最后成功的配置快照');
assert.equal(dialogs.at(-1).title, '保存失败');
homeSaveError = null;

await act(async () => { homeModelItem('视觉识别模型').props.onPress(); });
assert.equal(renderer.root.findByType('ModelPicker').props.selectedModel, 'vision');
await act(async () => { renderer.root.findByType('ModelPicker').props.onSelect('vision-next'); });
assert.equal(homeConfig.recognitionModelConfigId, 'vision-next');
assert.match(text(homeModelItem('视觉识别模型').children), /新视觉模型/, '保存后在开关下方显示新模型名');
for (const [title, kind] of [['视觉识别模型', 'ocr'], ['向量化模型', 'embedding']]) {
  await act(async () => { homeModelItem(title).props.onPress(); });
  const picker = renderer.root.findByType('ModelPicker');
  const manage = picker.props.onManageModels;
  await act(async () => { picker.props.onClose(); });
  manage();
  assert.deepEqual(calls.pop(), ['manage', kind], '收起选择弹窗后仍管理点击时的用途');
}

homeLoadError = new Error('模拟刷新失败');
const beforeRefreshFailureDialogs = dialogs.length;
await act(async () => { homeToggle('视觉识别表情').props.onValueChange(false); });
assert.equal(homeToggle('视觉识别表情').props.value, true, '刷新失败不能把已展示的旧快照改成未保存的新值');
assert.match(visible(), /模拟刷新失败/, '保存成功但刷新失败时显示真实读取错误');
assert.equal(dialogs.length, beforeRefreshFailureDialogs, '刷新失败不再误报为保存失败');
homeLoadError = null;
await act(async () => { homeAppStateListener('active'); });
assert.equal(homeToggle('视觉识别表情').props.value, false);
assert.doesNotMatch(visible(), /模拟刷新失败/);
await act(async () => { renderer.unmount(); });
assert.equal(homeProcessingListener, null);
assert.equal(homeAppStateListener, null);

homeLoadError = new Error('模拟首页加载失败');
await act(async () => { renderer = create(React.createElement(Home, { onBack() {}, onOpenProgress() {} })); });
assert.equal(dialogs.at(-1).title, '加载失败');
assert.match(dialogs.at(-1).message, /模拟首页加载失败/);
assert.equal(homeToggle('视觉识别表情').props.disabled, true, '读取失败不能显示成可操作的默认关闭状态');
assert.match(text(homeModelItem('视觉识别模型').children), /状态读取失败/);
homeLoadError = null;
await act(async () => { homeAppStateListener('active'); });
assert.equal(homeToggle('视觉识别表情').props.value, false, '首页加载失败后可由回前台操作恢复');
await act(async () => { renderer.unmount(); });

// 导入导出入口属于 Feature 内部视图切换；执行中的操作期间返回事件只被消费。
homeImportBusy = false;
await act(async () => { renderer = create(React.createElement(Home, { onBack() {}, onOpenProgress() {} })); });
const homeEntry = title => renderer.root.findAllByType('ListItem').find(item => item.props.title === title);
assert.ok(homeEntry('导入表情包'), '首页提供导入表情包入口');
assert.ok(homeEntry('导出表情包'), '首页提供导出表情包入口');
await act(async () => { homeEntry('导出表情包').props.onPress(); });
assert.equal(renderer.root.findAllByType('ExportScreen').length, 1, '进入导出页');
assert.ok(homeBackHandler.handler, '内部视图接管返回事件');
await act(async () => { homeBackHandler.handler(); });
assert.equal(renderer.root.findAllByType('ExportScreen').length, 0, '返回回到首页');
homeImportBusy = true;
await act(async () => { homeEntry('导入表情包').props.onPress(); });
assert.equal(renderer.root.findAllByType('ImportScreen').length, 1, '进入导入页');
await act(async () => { homeBackHandler.handler(); });
assert.equal(renderer.root.findAllByType('ImportScreen').length, 1, '导入执行中不因返回离开页面');
homeImportBusy = false;
await act(async () => { renderer.unmount(); });
// 面板格子与管理弹窗共用处理快照；总览的真实 consumer 是管理弹窗，不再直接铺在格子下方。
let panelProgress = disabledProgress;
const panelTheme = { colors: { text: { secondary: 'gray' }, icon: { primary: 'black', secondary: 'gray' },
  feedback: { error: 'red' }, brand: { onPrimary: 'white' } } };
const Panel = load('src/features/chat/presentation/messages/components/ChatEmojiPanel.tsx', {
  'react-native': { ...native, ScrollView: 'Scroll' }, 'expo-image-picker': {}, 'expo-file-system/legacy': {},
  '@expo/vector-icons': { Ionicons: 'Icon' }, '@shared/ui': ui, '@platform/device': {},
  '@shared/theme': { useTheme: () => panelTheme, useThemedStyles: () => ({}) },
  '@features/stickers': {
    StickerProcessingSummary, StickerAnnotationStatus: annotationStatusModule.StickerAnnotationStatus,
    useStickerProcessingProgress: () => ({ progress: panelProgress, error: null }),
    useStickerProgressNavigation: () => () => {},
    listStickerGroups: async () => [], listStickers: async () => panelProgress.items.map(item => item.sticker),
    subscribeStickerAnnotationChanged: () => () => {},
    resolveStickerMedia: async id => ({ localUri: `file:///${id}.png` }),
  },
  './chatEmojiPanelStyles': { createChatEmojiPanelStyles: () => ({}), STICKER_GRID_COLUMNS: 5 },
  './StickerManagementModals': { __esModule: true, default: function ManagementModals({ managementVisible, progress, progressError, onProgressPress }) {
    return managementVisible ? React.createElement(StickerProcessingSummary, { progress, error: progressError, onPress: onProgressPress }) : null;
  } },
}).default;
await act(async () => { renderer = create(React.createElement(Panel, { height: 280 })); });
const manage = renderer.root.findAllByType('TouchableOpacity').find(node => node.props.accessibilityLabel === '管理表情包');
assert.ok(manage, '应提供管理表情包入口');
await act(async () => { manage.props.onPress(); });
assert.match(visible(), /视觉识别已关闭/);
assert.doesNotMatch(visible(), /排队中|剩余/, '关闭时单张格子不把未识别图片画成排队中');
panelProgress = progress;
await act(async () => { renderer.update(React.createElement(Panel, { height: 280 })); });
assert.match(visible(), /剩余 1 张/);
assert.match(visible(), /排队中/);
panelProgress = { ...progress, items: progress.items.map(item => item.sticker.annotationStatus === 'pending'
  ? { ...item, sticker: { ...item.sticker, annotationStatus: 'processing' } } : item) };
await act(async () => { renderer.update(React.createElement(Panel, { height: 280 })); });
assert.match(visible(), /识别中/, '格子消费实时处理快照显示当前任务');
await act(async () => { renderer.unmount(); });
// 聊天编辑按实际保存用途提示必填项，普通编辑与部分保存不增加新的必填规则。
const formNative = { ...native, ScrollView: 'Scroll', Pressable: 'Pressable', TextInput: 'TextInput',
  StyleSheet: { absoluteFill: {} }, Modal: function VisibleModal({ visible, children }) {
    return visible ? React.createElement('Modal', {}, children) : null;
  } };
const formTheme = { ...panelTheme, colors: { ...panelTheme.colors, surface: { default: 'white' } } };
const Modals = load('src/features/chat/presentation/messages/components/StickerManagementModals.tsx', {
  'react-native': formNative, '@expo/vector-icons': { Ionicons: 'Icon' },
  '@features/stickers': { StickerProcessingSummary },
  '@shared/ui': { ...ui, KeyboardAvoidingContainer: 'KeyboardContainer' },
  '@shared/theme': { ThemedSurface: 'Surface', useTheme: () => formTheme, useThemedStyles: () => ({}) },
  './stickerManagementModalStyles': { STICKER_MODAL_CARD_RADIUS: 14, createStickerManagementModalStyles: () => ({}) },
}).default;
let formClosed = 0;
const formProps = { groups: [], stickerVisible: true, groupVisible: false,
  onStickerClose: () => formClosed++, onStickerSave: async input => calls.push(['modal-save', input]),
  onStickerDelete: async () => {}, onToggleFavorite: async () => {}, onGroupClose() {},
  onGroupCreate: async () => {}, onGroupRename: async () => {}, onGroupDelete: async () => {},
};
const formSticker = { ...row('待手填', 'failed', 'waiting_annotation').sticker, name: '', description: '', groupId: null, isFavorite: false };
await act(async () => { renderer = create(React.createElement(Modals, { ...formProps, sticker: formSticker })); });
let formName = renderer.root.findAllByType('Input').find(node => node.props.label.startsWith('名称'));
let formMeaning = renderer.root.findAllByType('Input').find(node => node.props.label.startsWith('含义/描述'));
assert.match(formName.props.label, /必填/);
assert.match(formMeaning.props.label, /选填/);
const beforeInvalidModal = calls.length;
await press('保存');
assert.equal(calls.length, beforeInvalidModal);
assert.equal(formClosed, 0, '未填写必填项时保留表单');
assert.match(formName.props.error, /请填写/);
assert.equal(formMeaning.props.error, undefined);
await act(async () => { formName.props.onChangeText('安慰猫'); });
await press('保存');
assert.equal(calls.at(-1)[1].name, '安慰猫');
assert.equal(calls.at(-1)[1].description, '', '手动标注可只填写名称');
assert.equal(formClosed, 1);
for (const status of ['ready', 'pending']) {
  await act(async () => { renderer.update(React.createElement(Modals, { ...formProps,
    sticker: { ...formSticker, annotationStatus: status, name: '普通编辑', description: '' } })); });
  formMeaning = renderer.root.findAllByType('Input').find(node => node.props.label.startsWith('含义/描述'));
  assert.match(formMeaning.props.label, /选填/);
  if (status === 'pending') assert.match(formMeaning.props.hint, /修改名称/);
  await press('保存');
  assert.equal(calls.at(-1)[1].description, '', '普通编辑仍允许按原有规则保存部分信息');
}
await act(async () => { renderer.unmount(); });
// 图库列表与编辑器读取当前语义；识别与编辑交错时只提交用户修改的字段。
const galleryInitial = { ...formSticker, id: 'library-cat', annotationStatus: 'processing',
  name: '图库猫', description: null, semanticRevision: 1 };
const galleryRecognized = { ...galleryInitial, annotationStatus: 'ready', name: '识别后的猫',
  description: '模型识别的含义', tags: ['模型标签'], semanticRevision: 2 };
let gallerySticker = galleryInitial;
let galleryProgress = { ...progress, items: [{ ...row('library-cat', 'processing', 'waiting_annotation'), sticker: galleryInitial }] };
const Library = load('src/features/stickers/presentation/stickerSystem/StickerSystemLibraryScreen.tsx', {
  'react-native': native, '@expo/vector-icons': { Ionicons: 'Icon' },
  '@shared/ui': { ...ui, EmptyState: 'EmptyState', ImageViewerModal: 'ImageViewer' },
  '@shared/theme': { ThemedSurface: 'Surface', useTheme: () => ({ ...formTheme, spacing: { lg: 16 } }) },
  '../../application/StickerCommands': { editStickerMetadata: async (id, input) => {
    calls.push(['library-save', id, input]);
    gallerySticker = { ...gallerySticker, ...input };
  } },
  '../../application/StickerQueries': {
    getStickerById: async () => gallerySticker,
    listStickerGroups: async () => [],
    listStickers: async () => [gallerySticker],
  },
  './styles': { useStickerSystemStyles: () => ({}) }, './StickerAnnotationStatus': annotationStatusModule,
  './StickerThumbnail': { StickerThumbnail: 'Thumbnail' },
  './useStickerProcessingProgress': { useStickerProcessingProgress: () => ({ progress: galleryProgress }) },
}).default;
await act(async () => { renderer = create(React.createElement(Library)); });
const openLibraryEditor = async name => {
  await act(async () => { renderer.root.findByProps({ accessibilityLabel: `编辑「${name}」` }).props.onPress(); });
};
const libraryInput = label => renderer.root.findAllByType('Input').find(node => node.props.label.startsWith(label));
// 数据库已写入识别结果，但图库的进度刷新尚未返回。
gallerySticker = galleryRecognized;
await openLibraryEditor('图库猫');
assert.equal(libraryInput('名称').props.value, galleryRecognized.name);
assert.equal(libraryInput('含义/描述').props.value, galleryRecognized.description);
formName = libraryInput('名称');
await act(async () => { formName.props.onChangeText('   '); });
const beforeInvalidLibrary = calls.length;
await press('保存');
assert.equal(calls.length, beforeInvalidLibrary);
assert.match(formName.props.error, /请填写/);
await act(async () => { formName.props.onChangeText(galleryRecognized.name); });
await press('保存');
assert.equal(calls.length, beforeInvalidLibrary, '没有修改的保存不应触发写入');
assert.equal(renderer.root.findAllByType('Sheet').length, 0);
galleryProgress = { ...galleryProgress, items: [{ ...galleryProgress.items[0], sticker: galleryRecognized }] };
await act(async () => { renderer.update(React.createElement(Library)); });
assert.ok(renderer.root.findByProps({ accessibilityLabel: '编辑「识别后的猫」' }));
assert.doesNotMatch(visible(), /识别中/);
await act(async () => { renderer.unmount(); });

gallerySticker = galleryInitial;
galleryProgress = { ...galleryProgress, items: [{ ...galleryProgress.items[0], sticker: galleryInitial }] };
await act(async () => { renderer = create(React.createElement(Library)); });
await openLibraryEditor('图库猫');
await act(async () => { libraryInput('标签').props.onChangeText('手动标签'); });
gallerySticker = galleryRecognized;
galleryProgress = { ...galleryProgress, items: [{ ...galleryProgress.items[0], sticker: galleryRecognized }] };
await act(async () => { renderer.update(React.createElement(Library)); });
await press('保存');
assert.deepEqual(calls.at(-1), ['library-save', 'library-cat', { tags: ['手动标签'] }]);
assert.equal(gallerySticker.name, galleryRecognized.name);
assert.equal(gallerySticker.description, galleryRecognized.description, '只修改标签时识别结果仍保留');
await openLibraryEditor('识别后的猫');
await act(async () => { libraryInput('含义/描述').props.onChangeText(''); });
await press('保存');
assert.deepEqual(calls.at(-1), ['library-save', 'library-cat', { description: '' }], '显式清空选填描述仍可保存');
await act(async () => { renderer.unmount(); });
// 图库空态指向新的导入入口；聊天面板的快捷导入保持不变。
const EmptyLibrary = load('src/features/stickers/presentation/stickerSystem/StickerSystemLibraryScreen.tsx', {
  'react-native': native, '@expo/vector-icons': { Ionicons: 'Icon' },
  '@shared/ui': { ...ui, EmptyState: 'EmptyState', ImageViewerModal: 'ImageViewer' },
  '@shared/theme': { ThemedSurface: 'Surface', useTheme: () => ({ ...formTheme, spacing: { lg: 16 } }) },
  '../../application/StickerCommands': { editStickerMetadata: async () => {} },
  '../../application/StickerQueries': {
    getStickerById: async () => gallerySticker,
    listStickerGroups: async () => [],
    listStickers: async () => [],
  },
  './styles': { useStickerSystemStyles: () => ({}) }, './StickerAnnotationStatus': annotationStatusModule,
  './StickerThumbnail': { StickerThumbnail: 'Thumbnail' },
  './useStickerProcessingProgress': { useStickerProcessingProgress: () => ({ progress: galleryProgress }) },
}).default;
await act(async () => { renderer = create(React.createElement(EmptyLibrary)); });
assert.match(renderer.root.findByType('EmptyState').props.description, /导入表情包/);
await act(async () => { renderer.unmount(); });

// 导入页：真实入口、零新增不提供移入按钮、分组失败保留本批 ID 供重选。
const copiedTexts = [];
let importSummary = null;
let groupFailure = null;
const groupedCalls = [];
const releasedSelections = [];
const readSelections = [];
let selectedDocument;
const importTheme = { spacing: { lg: 16, md: 12, sm: 8, xs: 4 }, colors: { text: { secondary: 'gray' }, brand: { primary: 'blue' } } };
const importAttempts = [];
const ImportScreen = load('src/features/stickers/presentation/stickerSystem/StickerImportScreen.tsx', {
  'react-native': native,
  'lucide-react-native': { FileJson: 'Icon', FolderArchive: 'Icon', Images: 'Icon', Link2: 'Icon' },
  './useStickerProcessingProgress': { useStickerProcessingProgress: () => ({ progress: disabledProgress, error: null }) },
  'expo-document-picker': { getDocumentAsync: async () => ({ canceled: false, assets: [{ uri: selectedDocument }] }) },
  'expo-image-picker': {
    launchImageLibraryAsync: async () => ({ canceled: false, assets: [{ uri: 'file:///cache/local.png', fileName: '小猫.png' }] }),
  },
  'expo-file-system': { File: class {
    constructor(uri) { this.uri = uri; this.size = uri.endsWith('large.json') ? 3 * 1024 * 1024 : 1024; }
    async text() { readSelections.push(this.uri); return '{}'; }
    delete() { releasedSelections.push(this.uri); }
  } },
  '@platform/device': { copyTextToClipboard: value => copiedTexts.push(value) },
  '@shared/ui': { ...ui, ToggleDetailRow: 'ToggleRow' },
  '@shared/theme': { ThemedSurface: 'Surface', useTheme: () => importTheme },
  '../../application/StickerCommands': { groupImportedStickers: async (ids, target) => {
    groupedCalls.push({ ids: [...ids], target });
    if (groupFailure) throw groupFailure;
    return { id: 'g1', name: target.newGroupName ?? '已有分组' };
  } },
  '../../application/StickerQueries': { listStickerGroups: async () => [{ id: 'g0', name: '已有分组' }] },
  '../../application/StickerPackExport': { saveStickerPackExample: async () => 'saved' },
  '../../application/StickerPackImport': {
    STICKER_PACK_MANIFEST_BYTES: 2 * 1024 * 1024,
    resolveImportName: entry => entry.name,
    createLocalImageImportEntries: assets => assets.map(asset => ({ label: asset.fileName, source: { kind: 'local', ...asset } })),
    createLinkImportEntries: value => [{ label: value, source: { kind: 'url', url: 'https://example.com/a.gif' } }],
    createJsonImportEntries: () => [],
    readZipImportEntries: async archiveUri => [{ label: '猫咪', source: { kind: 'zip', archiveUri, file: 'images/1.png' } }],
    runStickerImport: async (_entries, options) => {
      importAttempts.push({ entries: _entries, previous: options.previous });
      options.onProgress?.({ total: 1, processed: 1, added: 0, duplicated: 0, failed: 0, currentLabel: null });
      return importSummary;
    },
  },
  '../../domain/StickerPackFormat': {
    STICKER_PACK_CONVERSION_PROMPT: '转换提示词', STICKER_PACK_FORMAT_HELP: '格式说明', STICKER_PACK_JSON_EXAMPLE: '{}',
  },
  './stickerTransferStyles': { useStickerTransferStyles: () => ({}) },
}).default;
const zeroAdded = { total: 1, added: 0, duplicated: 1, failed: 0, cancelled: false, addedStickerIds: [],
  annotation: { ready: 0, pending: 0, manualRequired: 0 }, items: [{ label: '重复猫', status: 'duplicated' }] };
const twoAdded = { total: 2, added: 2, duplicated: 0, failed: 0, cancelled: false, addedStickerIds: ['a', 'b'],
  annotation: { ready: 1, pending: 1, manualRequired: 0 }, items: [{ label: '小猫', status: 'added' }, { label: '大猫', status: 'added' }] };
importSummary = zeroAdded;
await act(async () => { renderer = create(React.createElement(ImportScreen)); });
assert.doesNotMatch(visible(), /格式说明|复制标准模板/, '相册导入不展示 JSON 工具');
assert.match(visible(), /等比缩小/);
assert.match(visible(), /视觉识别 · 已关闭/);
await press('从相册选择');
assert.match(visible(), /小猫.png/);
assert.deepEqual(releasedSelections, [], '预览中保留选择器的缓存副本');
await press('标准 JSON');
assert.deepEqual(releasedSelections, ['file:///cache/local.png']);
selectedDocument = 'file:///cache/large.json';
assert.match(visible(), /复制标准模板/);
await press('选择 JSON 文件');
assert.match(visible(), /JSON 清单不能超过/);
assert.deepEqual(readSelections, [], '超限清单不能整份加载到 JS 内存');
assert.equal(releasedSelections.at(-1), selectedDocument);
await press('离线 ZIP');
selectedDocument = 'file:///cache/test.zip';
assert.match(visible(), /直接压成 ZIP/);
await press('选择 ZIP 文件');
assert.match(visible(), /猫咪/);
assert.ok(!releasedSelections.includes(selectedDocument));
await press('图床直链');
assert.equal(releasedSelections.at(-1), selectedDocument, '放弃离线预览后回收缓存压缩包');
await act(async () => {
  renderer.root.findAllByType('Input').find(node => node.props.label.startsWith('每行一条'))
    .props.onChangeText('猫猫 求安慰 https://example.com/a.gif');
});
const resultSheet = () => renderer.root.findByType(ui.ModalSheet);
const startImportButton = () => renderer.root.findByProps({ accessibilityLabel: '开始导入' });
await press('解析直链');
assert.equal(startImportButton().props.disabled, false);
await act(async () => { renderer.root.findByType('Input').props.onChangeText('猫猫 开玩笑 https://example.com/b.png'); });
assert.equal(renderer.root.findAllByProps({ accessibilityLabel: '开始导入' }).length, 0, '修改直链后不能提交旧预览');
await press('解析直链');
await press('本地图片');
assert.equal(renderer.root.findAllByProps({ accessibilityLabel: '开始导入' }).length, 0, '切换来源后不能提交旧预览');
await press('图床直链');
await press('解析直链');
await press('开始导入（1）');
assert.equal(resultSheet().props.visible, true);
assert.equal(resultSheet().props.title, '导入完成');
assert.equal(renderer.root.findAllByType('TouchableOpacity').some(node => text(node.children) === '选择分组'), false,
  '零新增不显示移入按钮');
await act(async () => { resultSheet().props.onClose(); });
assert.equal(groupedCalls.length, 0);
await press('本地图片');
await press('从相册选择');
const failedAttempt = { ...zeroAdded, duplicated: 0, failed: 1, items: [{ status: 'failed', label: '小猫.png', reason: '保存失败' }] };
importSummary = failedAttempt;
const releasedCount = releasedSelections.length;
await press('开始导入（1）');
assert.match(visible(), /小猫.png · 保存失败/);
assert.equal(releasedSelections.length, releasedCount);
importSummary = zeroAdded;
await press('重试失败项');
assert.equal(importAttempts.at(-1).previous, failedAttempt);
assert.equal(importAttempts.at(-1).entries[0].source.uri, 'file:///cache/local.png');
await press('查看新增和重复项');
assert.match(visible(), /重复 · 重复猫/);
await press('完成');
assert.equal(resultSheet().props.visible, false, '点击完成后收起结果弹窗并留在导入页');
assert.equal(releasedSelections.length, releasedCount + 1);
await press('从相册选择');
importSummary = failedAttempt;
await press('开始导入（1）');
assert.equal(resultSheet().props.title, '导入失败');
await press('完成');
assert.equal(resultSheet().props.visible, false, '导入失败点击完成后同样留在导入页并回收暂存');
assert.equal(releasedSelections.length, releasedCount + 2);
assert.match(visible(), /从相册选择/);
await press('图床直链');
importSummary = twoAdded;
await press('解析直链');
await press('开始导入（1）');
assert.equal(resultSheet().props.visible, true);
assert.equal(resultSheet().props.title, '导入成功');
assert.match(visible(), /新增 2 · 重复 0 · 失败 0/);
assert.match(visible(), /已标注 1 · 未识别 1 · 待手填 0/);
await press('选择分组');
groupFailure = new Error('目标分组已删除');
await press('已有分组');
await press('确认');
assert.deepEqual(groupedCalls.at(-1), { ids: ['a', 'b'], target: { groupId: 'g0' } },
  '只把本批新增 ID 交给分组命令');
assert.match(visible(), /分组失败.*目标分组已删除/);
assert.equal(resultSheet().props.title, '选择分组');
await press('取消');
assert.equal(resultSheet().props.title, '导入成功');
await press('选择分组');
groupFailure = null;
await act(async () => { renderer.root.findByProps({ label: '或新建分组' }).props.onChangeText('猫猫'); });
await press('确认');
assert.deepEqual(groupedCalls.at(-1), { ids: ['a', 'b'], target: { newGroupName: '猫猫' } });
assert.match(visible(), /已移入分组「猫猫」/);
assert.equal(renderer.root.findAllByType('TouchableOpacity').some(node => text(node.children) === '选择分组'), false,
  '分组成功后不再提供移入按钮');
await press('完成');
assert.equal(resultSheet().props.visible, false, '导入成功后点击完成留在当前导入页');
assert.match(visible(), /选择导入方式/);
await act(async () => { renderer.unmount(); });

// 导出页：选择数量与标注情况、缺图报告不静默漏项。
const exportStickers = [
  { ...row('导出猫A', 'ready', 'ready').sticker, groupId: null },
  { ...row('导出猫B', 'pending', 'waiting_annotation').sticker, groupId: 'cats' },
];
let exportPlan = null;
const exportCalls = [];
let exportIds = [];
const ExportScreen = load('src/features/stickers/presentation/stickerSystem/StickerExportScreen.tsx', {
  'react-native': native, '@expo/vector-icons': { Ionicons: 'Icon' },
  '@shared/ui': ui,
  '@shared/theme': { ThemedSurface: 'Surface', useTheme: () => ({ ...importTheme, colors: {
    ...importTheme.colors, brand: { primary: 'blue' }, icon: { secondary: 'gray' },
  } }) },
  '../../application/StickerQueries': {
    listUserStickersForExport: async () => exportStickers,
    listStickerGroups: async () => [{ id: 'cats', name: '小猫' }],
  },
  '../../application/StickerPackExport': {
    buildStickerExportPlan: async selected => { exportIds = selected.map(item => item.id); return exportPlan; },
    writeStickerExportArchive: async plan => { exportCalls.push(['write', plan]); return { uri: 'file:///cache/pack.zip', displayName: '猫猫合集.zip', dispose() {} }; },
    saveStickerExportArchive: async () => { exportCalls.push(['save']); return 'saved'; },
    shareStickerExportArchive: async () => { exportCalls.push(['share']); },
  },
  './StickerAnnotationStatus': annotationStatusModule,
  './StickerThumbnail': { StickerThumbnail: 'Thumbnail' },
  './stickerTransferStyles': { useStickerTransferStyles: () => ({}) },
}).default;
exportPlan = { name: '猫猫合集', manifestText: '{}', files: [], missing: [{ stickerId: 'b', name: '导出猫B', reason: '表情素材暂时不可用' }] };
await act(async () => { renderer = create(React.createElement(ExportScreen, { onFinished() {} })); });
assert.match(visible(), /已选 2 张 · 已标注 1 · 待识别 1 · 待手填 0/);
await press('保存到文件');
assert.match(visible(), /无法取得原图/);
assert.match(visible(), /导出猫B（表情素材暂时不可用）/);
assert.equal(exportCalls.length, 0, '缺图时不写 ZIP');
exportPlan = { name: '猫猫合集', manifestText: '{}', files: [{ path: 'images/001.jpg', sourceUri: 'file:///files/a.jpg' }], missing: [] };
assert.doesNotMatch(visible(), /状态加载中/, '未识别条目不应永久显示加载中');
await press('按分组');
await press('小猫');
assert.match(visible(), /已选 1 张 · 已标注 0/);
await press('未分组');
assert.match(visible(), /已选 2 张/);
await press('未分组');
await press('保存到文件');
assert.deepEqual(exportIds, ['导出猫B']);
assert.deepEqual(exportCalls.splice(0).map(call => call[0]), ['write', 'save']);
await press('自由多选');
await act(async () => { renderer.root.findByProps({ accessibilityLabel: '选择导出猫A' }).props.onPress(); });
await press('系统分享');
assert.deepEqual(exportIds, ['导出猫A']);
assert.deepEqual(exportCalls.map(call => call[0]), ['write', 'share']);
assert.match(visible(), /已打开系统分享面板/);
await act(async () => { renderer.unmount(); });
console.log('表情处理界面验证通过：排队与失败提示、逐张重试、手填含义、向量补齐、重建取消与摘要入口、'
  + '导入导出入口与零新增/分组失败重选、导出缺图报告。');
