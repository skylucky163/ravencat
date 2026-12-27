/** 一级摘要编辑页的 AI 重新总结交互：禁用原因、旧版确认偏好、忙碌互斥、草稿与保存边界。 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { loadTypeScriptModule as load } from '../../helpers/load-typescript-module.mjs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const jsxRuntime = createRequire(import.meta.url)('react/jsx-runtime');
const writes = [];
const rewriteCalls = [];
const availabilityCalls = [];
const dialogs = [];
const storageCalls = [];
const storage = new Map();
let storageGetHandler = null;
const baseSegment = {
  id: 'segment-b', conversationId: 'conversation', sequence: 2, content: '原始摘要正文', level: 'primary',
  compactionId: null, contextSequence: 2, messageCount: 10, batchSize: 10,
  sourceStartAt: '2026-10-04T04:00:00.000Z', sourceEndAt: '2026-10-04T04:05:00.000Z',
  timeZone: 'Asia/Shanghai', createdAt: '2026-10-04T05:00:00.000Z', updatedAt: '2026-10-04T05:00:00.000Z',
};
let segment = { ...baseSegment };
let availability = { available: true, reason: null, legacyCallSource: false };
let rewriteHandler = async () => ({ content: 'AI 重新总结草稿', baseToken: 'token-1' });
const storageApi = {
  getItem: async (key) => {
    storageCalls.push(['get', key]);
    if (storageGetHandler) return storageGetHandler(key);
    return storage.has(key) ? storage.get(key) : null;
  },
  setItem: async (key, value) => { storageCalls.push(['set', key, value]); storage.set(key, value); },
};
const reactNative = {
  ...Object.fromEntries(['Text', 'TextInput', 'View', 'Pressable', 'ScrollView', 'ActivityIndicator', 'KeyboardAvoidingView', 'Modal', 'TouchableOpacity', 'TouchableWithoutFeedback'].map((name) => [name, name])),
  AppState: { addEventListener: () => ({ remove() {} }) }, BackHandler: { addEventListener: () => ({ remove() {} }) },
  Dimensions: { get: () => ({ width: 400, height: 800 }) }, useWindowDimensions: () => ({ width: 400, height: 800 }),
  StyleSheet: { create: (value) => value },
};
const themeApi = {
  ThemedSurface: 'ThemedSurface',
  useTheme: () => ({ colors: { brand: { primary: 'blue' }, text: { primary: 'black', secondary: 'gray', tertiary: 'lightgray' }, feedback: { error: 'red' }, border: { default: 'gray' } } }),
  useThemedStyles: () => ({}),
};
const applicationMock = {
  getChatSummaryContext: async () => ({ segments: [segment], tasks: [], settings: {}, raw: [], contextSegments: [], pendingCalls: [], timeline: [], fixedStart: null }),
  getChatSummaryRewriteAvailability: async (...args) => { availabilityCalls.push(args); return availability; },
  rewriteChatSummary: (...args) => { rewriteCalls.push(args); return rewriteHandler(...args); },
  saveRewrittenChatSummary: async (...args) => { writes.push(['rewrite-save', ...args]); },
  editChatSummary: async (...args) => { writes.push(['edit', ...args]); },
  createChatSummary: async (...args) => { writes.push(['create', ...args]); },
  deleteChatSummary: async (...args) => { writes.push(['delete', ...args]); },
};
const sharedDependencies = { react: React, 'react/jsx-runtime': jsxRuntime };
const confirmModule = load('src/features/chat/summary/presentation/ChatSummaryRewriteConfirm.tsx', {
  ...sharedDependencies,
  'react-native': reactNative,
  '@react-native-async-storage/async-storage': { default: storageApi, ...storageApi },
  'lucide-react-native': Object.fromEntries(['Check', 'Square', 'ChevronRight', 'ChevronDown'].map((name) => [name, name])),
  '@shared/ui': { Button: 'Button', ModalSheet: 'ModalSheet' },
  '@shared/theme': themeApi,
});
const Editor = load('src/features/chat/summary/presentation/ChatSummaryEditorScreen.tsx', {
  ...sharedDependencies,
  'react-native': reactNative,
  'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
  '@shared/theme': themeApi,
  '@shared/ui': {
    AppTextInput: 'TextInput', KeyboardAvoidingContainer: 'KeyboardAvoidingContainer',
    NavigationHeader: 'NavigationHeader', useBusyBackHandler() {}, showAppDialog(options) { dialogs.push(options); },
  },
  '../application/ChatSummary': applicationMock,
  './chatSummaryStyles': { createChatSummaryStyles: () => ({}) },
  './ChatSummaryDiagnostics': { default: 'ChatSummaryDiagnostics' },
  './ChatSecondarySummaryScreen': { default: 'ChatSecondarySummaryScreen' },
  './ChatSummaryRewriteConfirm': confirmModule,
}).default;
const { shouldConfirmLegacyChatSummaryRewrite } = confirmModule;

let renderer;
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
async function renderEditor(props = {}) {
  await act(async () => { renderer = TestRenderer.create(React.createElement(Editor, { conversationId: 'conversation', onBack() {}, onEditSource() {}, ...props })); });
  await flush();
}
function reset({ nextSegment = baseSegment, nextAvailability = { available: true, reason: null, legacyCallSource: false } } = {}) {
  segment = { ...nextSegment };
  availability = { ...nextAvailability };
  writes.length = 0; rewriteCalls.length = 0; availabilityCalls.length = 0; dialogs.length = 0;
  storage.clear(); storageCalls.length = 0; storageGetHandler = null;
  rewriteHandler = async () => ({ content: 'AI 重新总结草稿', baseToken: 'token-1' });
}
const text = (node) => node.children.map((child) => typeof child === 'string' ? child : text(child)).join('');
const textNodes = () => renderer.root.findAllByType('Text');
const hasText = (fragment) => textNodes().some((node) => text(node).includes(fragment));
const rewriteButton = () => renderer.root.findByProps({ accessibilityLabel: 'AI 重新总结' });
const saveButton = () => renderer.root.findByType('NavigationHeader').props.rightButton;

try {
  // 自动摘要：展示时间范围、可重写；手动/无原文来源显示原因并置灰。
  reset();
  await renderEditor({ segmentId: segment.id });
  assert.equal(rewriteButton().props.disabled, false);
  assert.ok(hasText('原始对话时间范围：' + new Date(segment.sourceStartAt).toLocaleString() + ' 至 ' + new Date(segment.sourceEndAt).toLocaleString()));
  assert.ok(hasText('根据这段摘要对应的最新原始对话重新生成'));
  await act(async () => { renderer.unmount(); });

  reset({ nextSegment: { ...baseSegment, id: 'manual', batchSize: null }, nextAvailability: { available: false, reason: '手动新增的摘要没有对应的原始对话，无法重新总结。', legacyCallSource: false } });
  await renderEditor({ segmentId: 'manual' });
  assert.equal(rewriteButton().props.disabled, true);
  assert.ok(hasText('手动新增的摘要没有对应的原始对话，无法重新总结。'));
  await act(async () => { renderer.unmount(); });

  reset({ nextAvailability: { available: false, reason: '对应的原始对话已不存在，无法重新总结。', legacyCallSource: false } });
  await renderEditor({ segmentId: baseSegment.id });
  assert.equal(rewriteButton().props.disabled, true);
  assert.ok(hasText('对应的原始对话已不存在，无法重新总结。'));
  await act(async () => { renderer.unmount(); });

  // 新增摘要页面不提供重写。
  reset();
  await renderEditor();
  assert.equal(renderer.root.findAllByProps({ accessibilityLabel: 'AI 重新总结' }).length, 0);
  assert.equal(availabilityCalls.length, 0);
  await act(async () => { renderer.unmount(); });

  // 旧版自动摘要：取消不保存偏好且不请求模型；确认不勾选不保存；勾选并确认才保存独立偏好。
  reset({ nextSegment: { ...baseSegment }, nextAvailability: { available: true, reason: null, legacyCallSource: true } });
  await renderEditor({ segmentId: baseSegment.id });
  await act(async () => { rewriteButton().props.onPress(); });
  let modal = renderer.root.findByType('ModalSheet');
  assert.equal(modal.props.title, '重新总结');
  assert.ok(hasText('此摘要由旧版本生成，未记录对应的通话来源。如果原摘要包含通话内容，重新总结后可能丢失这些信息。'));
  assert.equal(rewriteCalls.length, 0);
  await act(async () => { renderer.root.findAllByType('Button').find((node) => node.props.title === '取消').props.onPress(); });
  assert.equal(renderer.root.findAllByType('ModalSheet').length, 0);
  assert.equal(rewriteCalls.length, 0, '取消不发起模型请求');
  assert.equal(storageCalls.some((call) => call[0] === 'set'), false, '取消不保存偏好');
  await act(async () => { rewriteButton().props.onPress(); });
  modal = renderer.root.findByType('ModalSheet');
  assert.ok(modal);
  await act(async () => { renderer.root.findAllByType('Button').find((node) => node.props.title === '确认重写').props.onPress(); await Promise.resolve(); await Promise.resolve(); });
  await flush();
  assert.equal(rewriteCalls.length, 1, '确认后发起一次重写');
  assert.equal(storageCalls.some((call) => call[0] === 'set'), false, '未勾选不保存偏好');
  assert.equal(renderer.root.findAllByType('ModalSheet').length, 0);
  assert.equal(renderer.root.findByType('TextInput').props.value, 'AI 重新总结草稿');
  await act(async () => { renderer.unmount(); });

  reset({ nextSegment: { ...baseSegment }, nextAvailability: { available: true, reason: null, legacyCallSource: true } });
  await renderEditor({ segmentId: baseSegment.id });
  await act(async () => { rewriteButton().props.onPress(); });
  await act(async () => { renderer.root.findByProps({ accessibilityLabel: '不再提示' }).props.onPress(); });
  assert.equal(renderer.root.findByProps({ accessibilityLabel: '不再提示' }).props.accessibilityState.checked, true);
  await act(async () => { renderer.root.findAllByType('Button').find((node) => node.props.title === '确认重写').props.onPress(); await Promise.resolve(); await Promise.resolve(); });
  await flush();
  assert.equal(storage.get('chat.summary.rewrite.skip-legacy-call-warning'), 'true', '勾选并确认后保存本机偏好');
  assert.equal(storage.has('chat.regeneration.skip-confirm'), false, '偏好独立于普通回复重写提示');
  assert.equal(rewriteCalls.length, 1);
  assert.equal(await shouldConfirmLegacyChatSummaryRewrite(), false);
  await act(async () => { renderer.unmount(); });

  // 已有“不再提示”偏好时直接开始重写，不再弹窗。
  reset({ nextSegment: { ...baseSegment }, nextAvailability: { available: true, reason: null, legacyCallSource: true } });
  storage.set('chat.summary.rewrite.skip-legacy-call-warning', 'true');
  await renderEditor({ segmentId: baseSegment.id });
  await act(async () => { rewriteButton().props.onPress(); await Promise.resolve(); });
  await flush();
  assert.equal(renderer.root.findAllByType('ModalSheet').length, 0);
  assert.equal(rewriteCalls.length, 1);
  await act(async () => { renderer.unmount(); });

  // 延迟偏好读取期间连续点击：同步资格只允许一次偏好读取和一次模型请求。
  reset({ nextSegment: { ...baseSegment }, nextAvailability: { available: true, reason: null, legacyCallSource: true } });
  storage.set('chat.summary.rewrite.skip-legacy-call-warning', 'true');
  let finishPreference;
  storageGetHandler = () => new Promise((resolve) => { finishPreference = resolve; });
  let finishDelayedRewrite;
  const delayedRewrite = new Promise((resolve) => { finishDelayedRewrite = resolve; });
  rewriteHandler = () => delayedRewrite;
  await renderEditor({ segmentId: baseSegment.id });
  await act(async () => {
    const press = rewriteButton().props.onPress;
    press(); press();
  });
  assert.equal(storageCalls.filter((call) => call[0] === 'get').length, 1, '连续点击只读取一次偏好');
  assert.equal(rewriteCalls.length, 0);
  assert.equal(renderer.root.findByType('TextInput').props.editable, false, '偏好读取期间页面已互斥');
  await act(async () => { finishPreference('true'); await Promise.resolve(); await Promise.resolve(); });
  assert.equal(rewriteCalls.length, 1, '连续点击最多发起一个模型请求');
  await act(async () => { finishDelayedRewrite({ content: '唯一重写结果', baseToken: 'token-single' }); await Promise.resolve(); await Promise.resolve(); });
  await flush();
  assert.equal(rewriteCalls.length, 1);
  assert.equal(renderer.root.findByType('TextInput').props.value, '唯一重写结果');
  await act(async () => { renderer.unmount(); });

  // 确认弹窗期间保持互斥；取消释放资格，可再次发起。
  reset({ nextSegment: { ...baseSegment }, nextAvailability: { available: true, reason: null, legacyCallSource: true } });
  await renderEditor({ segmentId: baseSegment.id });
  await act(async () => {
    const press = rewriteButton().props.onPress;
    press(); press();
  });
  assert.equal(storageCalls.filter((call) => call[0] === 'get').length, 1, '首次点击只读取一次偏好并打开确认');
  assert.equal(renderer.root.findAllByType('ModalSheet').length, 1);
  await act(async () => { rewriteButton().props.onPress(); });
  assert.equal(storageCalls.filter((call) => call[0] === 'get').length, 1, '确认弹窗打开期间不重复读取偏好或发起请求');
  await act(async () => { renderer.root.findAllByType('Button').find((node) => node.props.title === '取消').props.onPress(); });
  assert.equal(renderer.root.findAllByType('ModalSheet').length, 0);
  assert.equal(renderer.root.findByType('TextInput').props.editable, true, '取消后释放页面互斥');
  await act(async () => { rewriteButton().props.onPress(); });
  assert.equal(storageCalls.filter((call) => call[0] === 'get').length, 2, '取消后可再次进入重写流程');
  assert.equal(renderer.root.findAllByType('ModalSheet').length, 1);
  await act(async () => { renderer.root.findAllByType('Button').find((node) => node.props.title === '确认重写').props.onPress(); await Promise.resolve(); await Promise.resolve(); });
  await flush();
  assert.equal(rewriteCalls.length, 1);
  await act(async () => { renderer.unmount(); });

  // 偏好读取期间卸载：迟到结果不发起模型请求。
  reset({ nextSegment: { ...baseSegment }, nextAvailability: { available: true, reason: null, legacyCallSource: true } });
  storage.set('chat.summary.rewrite.skip-legacy-call-warning', 'true');
  let finishUnmountedPreference;
  storageGetHandler = () => new Promise((resolve) => { finishUnmountedPreference = resolve; });
  await renderEditor({ segmentId: baseSegment.id });
  await act(async () => { rewriteButton().props.onPress(); });
  await act(async () => { renderer.unmount(); });
  await act(async () => { finishUnmountedPreference('true'); await Promise.resolve(); await Promise.resolve(); });
  assert.equal(rewriteCalls.length, 0, '卸载后迟到的偏好结果不能发起请求');

  // 重写期间置灰输入/保存/删除/重复发起；成功只填草稿，继续修改后保存走重写保存入口。
  reset();
  let finishRewrite;
  const pendingRewrite = new Promise((resolve) => { finishRewrite = resolve; });
  rewriteHandler = () => pendingRewrite;
  await renderEditor({ segmentId: baseSegment.id });
  await act(async () => { renderer.root.findByType('TextInput').props.onChangeText('发起前的未保存草稿'); });
  await act(async () => { rewriteButton().props.onPress(); await Promise.resolve(); });
  assert.equal(renderer.root.findByType('TextInput').props.editable, false);
  assert.equal(saveButton().props.disabled, true);
  assert.equal(rewriteButton().props.disabled, true);
  assert.ok(hasText('AI 重新总结中…'));
  assert.ok(hasText('AI 正在根据原始对话重新总结'));
  const deleteControl = renderer.root.findAllByType('Pressable').find((node) => node.findAllByType('Text').some((child) => text(child) === '删除这段摘要'));
  assert.equal(deleteControl.props.disabled, true);
  await act(async () => { rewriteButton().props.onPress(); });
  assert.equal(rewriteCalls.length, 1, '忙碌期间不重复发起重写');
  // 页面加载时的目标版本作为陈旧页面检查依据，不使用未保存草稿内容。
  assert.deepEqual(rewriteCalls[0][2], { content: baseSegment.content, updatedAt: baseSegment.updatedAt });
  await act(async () => { finishRewrite({ content: 'AI 新草稿', baseToken: 'token-2' }); await Promise.resolve(); await Promise.resolve(); });
  await flush();
  assert.equal(renderer.root.findByType('TextInput').props.editable, true);
  assert.equal(renderer.root.findByType('TextInput').props.value, 'AI 新草稿');
  assert.equal(saveButton().props.disabled, false);
  assert.ok(hasText('AI 已重新总结，结果只填入草稿'));
  assert.equal(writes.length, 0, '重写成功尚未保存时不写数据库');
  await act(async () => { renderer.root.findByType('TextInput').props.onChangeText('AI 新草稿后再手改'); });
  await act(async () => { saveButton().props.onPress(); await Promise.resolve(); });
  await flush();
  assert.deepEqual(writes, [['rewrite-save', 'conversation', baseSegment.id, 'token-2', 'AI 新草稿后再手改']]);
  await act(async () => { renderer.unmount(); });

  // 未保存退出：不调用保存入口。
  reset();
  let onBackCount = 0;
  await renderEditor({ segmentId: baseSegment.id, onBack: () => { onBackCount++; } });
  await act(async () => { rewriteButton().props.onPress(); await Promise.resolve(); });
  await flush();
  assert.equal(renderer.root.findByType('TextInput').props.value, 'AI 重新总结草稿');
  await act(async () => { renderer.root.findByType('NavigationHeader').props.onGoBack(); });
  assert.equal(onBackCount, 1);
  assert.equal(writes.length, 0, '未保存退出不修改数据库');
  await act(async () => { renderer.unmount(); });

  // 失败与“本批无新增”保留发起前的手动草稿并提供明确反馈。
  reset();
  rewriteHandler = async () => { throw new Error('模型连接失败'); };
  await renderEditor({ segmentId: baseSegment.id });
  await act(async () => { renderer.root.findByType('TextInput').props.onChangeText('尚未保存的手动修改'); });
  await act(async () => { rewriteButton().props.onPress(); await Promise.resolve(); });
  await flush();
  assert.equal(renderer.root.findByType('TextInput').props.value, '尚未保存的手动修改');
  assert.equal(dialogs.at(-1).title, '重新总结失败');
  assert.match(dialogs.at(-1).message, /模型连接失败/);
  assert.equal(writes.length, 0);
  await act(async () => { renderer.unmount(); });

  // 失败后释放资格，允许重新发起。
  reset();
  let shouldFail = true;
  rewriteHandler = async () => {
    if (shouldFail) { shouldFail = false; throw new Error('临时失败'); }
    return { content: '失败后重试成功', baseToken: 'token-retry' };
  };
  await renderEditor({ segmentId: baseSegment.id });
  await act(async () => { rewriteButton().props.onPress(); await Promise.resolve(); });
  await flush();
  assert.equal(dialogs.at(-1).title, '重新总结失败');
  assert.equal(rewriteButton().props.disabled, false, '失败后释放互斥');
  await act(async () => { rewriteButton().props.onPress(); await Promise.resolve(); });
  await flush();
  assert.equal(rewriteCalls.length, 2, '失败后允许再次发起');
  assert.equal(renderer.root.findByType('TextInput').props.value, '失败后重试成功');
  await act(async () => { renderer.unmount(); });

  // 完成后释放资格，可以再次发起下一次重写。
  reset();
  await renderEditor({ segmentId: baseSegment.id });
  await act(async () => { rewriteButton().props.onPress(); await Promise.resolve(); });
  await flush();
  assert.equal(rewriteCalls.length, 1);
  assert.equal(rewriteButton().props.disabled, false, '完成后释放互斥');
  await act(async () => { rewriteButton().props.onPress(); await Promise.resolve(); });
  await flush();
  assert.equal(rewriteCalls.length, 2, '完成后允许再次发起');
  await act(async () => { renderer.unmount(); });

  reset();
  rewriteHandler = async () => ({ content: null, baseToken: null });
  await renderEditor({ segmentId: baseSegment.id });
  await act(async () => { renderer.root.findByType('TextInput').props.onChangeText('手动草稿保留'); });
  await act(async () => { rewriteButton().props.onPress(); await Promise.resolve(); });
  await flush();
  assert.equal(renderer.root.findByType('TextInput').props.value, '手动草稿保留');
  assert.equal(dialogs.at(-1).title, '本批无新增');
  assert.equal(writes.length, 0);
  await act(async () => { renderer.unmount(); });

  // 旧编辑页面在目标被他处修改后发起重写：拒绝并保留草稿与手动修改。
  reset();
  rewriteHandler = async () => { throw new Error('这段摘要已被修改，请重新打开后再重新总结'); };
  await renderEditor({ segmentId: baseSegment.id });
  await act(async () => { renderer.root.findByType('TextInput').props.onChangeText('旧页面草稿'); });
  await act(async () => { rewriteButton().props.onPress(); await Promise.resolve(); });
  await flush();
  assert.equal(renderer.root.findByType('TextInput').props.value, '旧页面草稿');
  assert.equal(dialogs.at(-1).title, '重新总结失败');
  assert.match(dialogs.at(-1).message, /已被修改/);
  assert.equal(writes.length, 0);
  await act(async () => { renderer.unmount(); });

  console.log('一级摘要 AI 重新总结页面验证通过：来源范围展示、禁用原因、旧版确认偏好、忙碌互斥、草稿保留与保存边界。');
} finally {
  try { await act(async () => { renderer?.unmount(); }); } catch {}
}
