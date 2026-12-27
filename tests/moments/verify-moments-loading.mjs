/** 真实 React 生命周期验证：图片暂存态、刷新复用、封面更新与旧请求隔离。 */
import { repoRoot as root } from '../helpers/repo-root.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { act, create } from 'react-test-renderer';
import ts from 'typescript';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function load(relative, mocks) {
  const compiled = ts.transpileModule(fs.readFileSync(path.join(root, relative), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', compiled)((name) => {
    if (name === 'react/jsx-runtime') return jsxRuntime;
    assert.ok(Object.hasOwn(mocks, name), `缺少依赖：${name}`);
    return mocks[name];
  }, module, module.exports);
  return module.exports;
}
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const pending = new Map();
const reads = [];
const MediaImage = load('src/features/media/presentation/MediaAssetImage.tsx', {
  react: React,
  'react-native': {
    ActivityIndicator: 'Spinner', Image: 'Image', Text: 'Text', View: 'View',
    StyleSheet: { create: (styles) => styles, absoluteFillObject: {} },
  },
  '@shared/theme': { useTheme: () => ({ colors: { brand: { primary: '#123' }, text: { secondary: '#456' } } }) },
  '../application/MediaAssetRuntime': { resolveMediaAsset: (id) => {
    reads.push(id);
    const request = deferred();
    pending.set(id, request);
    return request.promise;
  } },
}).default;
const renderImage = (id) => React.createElement(MediaImage, { mediaAssetId: id, style: {}, resizeMode: 'cover' });
let renderer;
await act(async () => { renderer = create(renderImage('first')); });
assert.equal(renderer.root.findAllByType('Spinner').length, 1, '文件解析期间有占位');
await act(async () => { pending.get('first').resolve({ localUri: 'file:///first.jpg' }); });
assert.equal(renderer.root.findByType('Image').props.source.uri, 'file:///first.jpg');
assert.equal(renderer.root.findAllByType('Spinner').length, 1, '文件解析完成仍等待原生图片解码');
await act(async () => { renderer.root.findByType('Image').props.onLoad(); });
assert.equal(renderer.root.findAllByType('Spinner').length, 0);
await act(async () => { renderer.update(renderImage('first')); });
assert.deepEqual(reads, ['first'], '刷新其他事实不能重新解析同一图片');

await act(async () => { renderer.update(renderImage('old')); });
await act(async () => { renderer.update(renderImage('new')); });
await act(async () => { pending.get('old').resolve({ localUri: 'file:///old.jpg' }); });
assert.equal(renderer.root.findAllByType('Image').length, 0, '旧请求返回不能覆盖新资产');
assert.equal(renderer.root.findAllByType('Spinner').length, 1);
await act(async () => { pending.get('new').resolve({ localUri: 'file:///new.jpg' }); });
await act(async () => { renderer.root.findByType('Image').props.onError(); });
assert.equal(renderer.root.findAllByType('Spinner').length, 0, '原生解码失败结束暂存态');
assert.equal(renderer.root.findByType('Text').children.join(''), '图片不可用');
assert.equal(renderer.root.findAllByType('Image').length, 0);
await act(async () => { renderer.unmount(); });

// 资源缺失在展示边界终结，不能让加载指示器永久转动。
await act(async () => { renderer = create(renderImage('missing')); });
const warn = console.warn;
try {
  console.warn = () => {};
  await act(async () => { pending.get('missing').reject(new Error('backing missing')); });
} finally { console.warn = warn; }
assert.equal(renderer.root.findAllByType('Spinner').length, 0);
assert.equal(renderer.root.findByType('Text').children.join(''), '图片不可用');
await act(async () => { renderer.unmount(); });

// 首次读取之前已经处于加载态，焦点刷新保留旧列表。
let pageRequest = deferred();
const pageOptions = [];
const interactionCalls = [];
const useMoments = load('src/features/moments/presentation/useMoments.ts', {
  react: React,
  '@features/assistants': { subscribeAssistantLifecycleChanged: () => () => {} },
  '@features/profile': { SELF_USER_PROFILE_ID: 'self' },
  '../presentationFacade': {
    subscribeMomentChanges: () => () => {},
    getCurrentMomentUserProfile: async () => ({ id: 'self', name: '用户' }),
    listMomentRecords: (_profile, options) => { pageOptions.push(options); return pageRequest.promise; },
    createUserMomentLike: async momentId => { interactionCalls.push(momentId); },
  },
  '../application/MomentMediaAnalysis': { subscribeMomentMediaAnalysisUpdated: () => () => {} },
  '../application/EditMoment': { subscribeMomentEdited: () => () => {} },
}).default;
let state;
function Probe({ agentId }) { state = useMoments(agentId); return null; }
await act(async () => { renderer = create(React.createElement(Probe)); });
assert.equal(state.initialLoading, true, '首次渲染不闪出空列表');
let loading;
await act(async () => { loading = state.loadMoments(); });
const firstPage = [{ id: 'moment-1', createdAt: '2026-10-07', media: [] }];
await act(async () => { pageRequest.resolve(firstPage); await loading; });
assert.equal(state.initialLoading, false);
assert.deepEqual(state.moments, firstPage);
pageRequest = deferred();
await act(async () => { loading = state.reloadLoadedMoments(); });
assert.equal(state.refreshing, true);
assert.equal(state.initialLoading, false);
assert.deepEqual(state.moments, firstPage, '刷新等待期间保留已有内容');
await act(async () => { pageRequest.resolve(firstPage); await loading; });
await act(async () => { renderer.unmount(); });

// 指定作者的首次读取、续页和互动后刷新始终使用同一个稳定 actor key。
pageRequest = deferred();
await act(async () => { renderer = create(React.createElement(Probe, { agentId: 'stable-agent' })); });
await act(async () => { loading = state.loadMoments(); });
const authoredPage = Array.from({ length: 6 }, (_, index) => ({ id: `ai-${index}`, createdAt: '2026-10-07', media: [] }));
await act(async () => { pageRequest.resolve(authoredPage); await loading; });
assert.deepEqual(pageOptions.at(-1).author, { actorType: 'ai', actorId: 'stable-agent' });
pageRequest = deferred();
await act(async () => { loading = state.loadMoreMoments(); });
assert.deepEqual(pageOptions.at(-1).cursor, { createdAt: '2026-10-07', id: 'ai-4' });
assert.deepEqual(pageOptions.at(-1).author, { actorType: 'ai', actorId: 'stable-agent' });
await act(async () => { pageRequest.resolve([]); await loading; });
pageRequest = deferred();
await act(async () => { loading = state.addLike('ai-0'); });
await act(async () => { pageRequest.resolve(authoredPage); await loading; });
assert.deepEqual(interactionCalls, ['ai-0'], 'AI 朋友圈的互动仍调用用户点赞命令');
assert.deepEqual(pageOptions.at(-1).author, { actorType: 'ai', actorId: 'stable-agent' });
await act(async () => { renderer.unmount(); });

// 保活页面刷新动态或导航回调时，已显示的封面不能退回默认图或重新读取。
const profileListeners = new Set();
const initialCoverRead = deferred();
let profileReads = 0;
const coverController = load('src/features/moments/presentation/useMomentsCover.ts', {
  react: React,
  '@shared/ui': {},
  'react-native': {},
  'expo-image-picker': {},
  '@platform/device/DeviceMediaService': {},
  '../../../../assets/ravenphone_bg.png': 'default-cover',
  '@features/profile': {
    DEFAULT_USER_PROFILE: { name: '用户', avatar: null, momentsCover: null, momentsCoverMediaAssetId: null },
    getCurrentUserProfile: () => { profileReads++; return initialCoverRead.promise; },
    subscribeUserProfileUpdated: listener => {
      profileListeners.add(listener);
      return () => { profileListeners.delete(listener); };
    },
  },
});
const theme = {
  colors: {
    background: { app: '#fff', screen: '#fff' }, surface: { default: '#fff' },
    text: { secondary: '#666', tertiary: '#999' }, brand: { primary: '#123', onPrimary: '#fff' },
    icon: { primary: '#123' }, border: { light: '#eee' },
  },
  effects: { glass: { enabled: false } }, spacing: { sm: 4, lg: 16, xl: 24 },
  radius: { sm: 4 }, shadow: { md: {} },
};
const nativeUI = {
  ActivityIndicator: 'Spinner', ImageBackground: 'CoverImage', Text: 'Text',
  TouchableOpacity: 'Button', View: 'View', StyleSheet: { create: styles => styles },
};
const { default: SpaceCover } = load('src/features/assistants/presentation/profile/AssistantSpaceCover.tsx', {
  react: React, 'react-native': { ...nativeUI, Image: 'SpaceDefaultImage' },
  '@features/media': { MediaAssetImage: 'SpaceMediaImage' }, '../../../../../assets/stars.jpg': 'default-stars',
});
const Header = load('src/features/moments/presentation/MomentsHeader.tsx', {
  react: React, 'react-native': nativeUI,
  '@expo/vector-icons': { Ionicons: 'Icon' },
  '@shared/ui': { UserAvatar: 'Avatar', AIAvatar: 'AIAvatar', ImageViewerModal: 'ImageViewer', showAppDialog: () => {} },
  '@shared/ui/NavigationHeader': 'NavigationHeader',
  '@shared/theme': { useTheme: () => theme },
  './useMomentsCover': coverController,
  '@features/assistants': { AssistantSpaceCover: SpaceCover, DEFAULT_ASSISTANT_SPACE_COVER_SOURCE: 'default-stars' },
  '@features/media': { resolveMediaAsset: async mediaAssetId => ({ localUri: `file://${mediaAssetId}` }) },
}).default;
// 复用 FlatList 的公开契约：元素直接渲染，组件类型通过 React 创建实例。
function FlatList({ ListHeaderComponent, ListEmptyComponent, data }) {
  const header = React.isValidElement(ListHeaderComponent)
    ? ListHeaderComponent
    : React.createElement(ListHeaderComponent);
  return React.createElement(React.Fragment, null, header, data.length === 0 ? ListEmptyComponent : null);
}
const noop = () => {};
let timelineReloads = 0;
const timeline = {
  moments: [{ id: 'moment-1' }], initialLoading: false, refreshing: false,
  loadingMore: false, hasMoreMoments: false, currentUserId: 'self',
  loadMoments: noop, loadMoreMoments: noop, reloadLoadedMoments: () => { timelineReloads++; },
};
const Tab = load('src/features/moments/presentation/MomentsTab.tsx', {
  react: React, 'react-native': { ...nativeUI, FlatList },
  '@shared/ui': {}, 'react-native-safe-area-context': { SafeAreaView: 'SafeArea' },
  '@shared/theme': { useTheme: () => theme }, './useMoments': () => timeline,
  './MomentItem': 'MomentItem', './MomentsHeader': Header,
  './momentActionFeedback': {},
}).default;
const renderTab = revision => React.createElement(Tab, {
  refreshRevision: revision, onPublishPress: () => {}, onSettingsPress: () => {},
});
await act(async () => { renderer = create(renderTab(0)); });
assert.equal(renderer.root.findByType('CoverImage').props.source, 'default-cover');
await act(async () => {
  initialCoverRead.resolve({ name: '用户', avatar: null, momentsCover: 'file:///cover.jpg', momentsCoverMediaAssetId: 'cover' });
});
const loadedCoverSource = renderer.root.findByType('CoverImage').props.source;
assert.deepEqual(loadedCoverSource, { uri: 'file:///cover.jpg' });
await act(async () => { renderer.update(renderTab(1)); });
await act(async () => { renderer.update(renderTab(2)); });
assert.equal(timelineReloads, 2, '切回页面仍刷新动态');
assert.equal(profileReads, 1, '切回页面不能重新读取封面资料');
assert.deepEqual(renderer.root.findByType('CoverImage').props.source, loadedCoverSource, '切回页面保留已显示的图片来源');
await act(async () => { renderer.update(renderTab(2)); });
assert.equal(profileReads, 1, '导航回调变化不能重挂载封面');
await act(async () => {
  for (const listener of profileListeners) listener({ name: '新名称', avatar: null, momentsCover: 'file:///new-cover.jpg', momentsCoverMediaAssetId: 'new-cover' });
});
assert.deepEqual(renderer.root.findByType('CoverImage').props.source, { uri: 'file:///new-cover.jpg' }, '已提交的新封面即时显示');
assert.equal(renderer.root.findByType('Avatar').props.name, '新名称');
await act(async () => {
  for (const listener of profileListeners) listener({ name: '新名称', avatar: null, momentsCover: null, momentsCoverMediaAssetId: null });
});
assert.equal(renderer.root.findByType('CoverImage').props.source, 'default-cover', '恢复默认封面即时同步');
await act(async () => { renderer.unmount(); });
assert.equal(profileListeners.size, 0, '封面卸载后解除资料订阅');
// AI 页面复用列表和封面布局，不读取用户封面，也不提供代替 AI 发布的入口。
const readsBeforeAI = profileReads;
await act(async () => { renderer = create(React.createElement(Tab, {
  refreshRevision: 0, onBack: noop,
  assistant: { agentId: 'agent-ai', name: 'AI 名称', avatar: 'file:///ai.jpg', profileCoverMediaAssetId: null },
})); });
assert.equal(profileReads, readsBeforeAI, 'AI 封面不挂载用户资料控制器');
assert.equal(profileListeners.size, 0);
assert.equal(renderer.root.findByType('SpaceDefaultImage').props.source, 'default-stars', 'AI 默认空间封面与用户封面独立');
assert.equal(renderer.root.findByType('AIAvatar').props.avatarUrl, 'file:///ai.jpg');
assert.equal(renderer.root.findAllByType('Avatar').length, 0);
assert.equal(renderer.root.findByType('NavigationHeader').props.title, '朋友圈');
assert.equal(renderer.root.findByType('NavigationHeader').props.onGoBack, noop);
assert.equal(renderer.root.findAllByType('ImageViewer').filter(node => node.props.visible).length, 0, '未点击封面时不显示图片预览');
assert.equal(renderer.root.findAllByType('Button')
  .filter(node => node.props.accessibilityLabel !== '查看封面').length, 0, 'AI 朋友圈不提供发布和设置按钮');
await act(async () => renderer.root.findAllByType('Button')
  .find(node => node.props.accessibilityLabel === '查看封面').props.onPress());
const openedViewer = renderer.root.findAllByType('ImageViewer').find(node => node.props.visible);
assert.ok(openedViewer, 'AI 空间封面点击进入共享图片预览');
assert.equal(openedViewer.props.sources[0], 'default-stars', '默认封面同样可预览');
timeline.moments = [];
await act(async () => { renderer.update(React.createElement(Tab, {
  refreshRevision: 0, onBack: noop,
  assistant: { agentId: 'agent-ai', name: 'AI 名称', avatar: 'file:///ai.jpg', profileCoverMediaAssetId: 'ai-space-cover' },
})); });
assert.ok(renderer.root.findAllByType('Text').some(node => node.children.join('') === 'TA 还没有发布朋友圈'));
assert.equal(typeof renderer.root.findByType(FlatList).props.onRefresh, 'function', '空列表仍可下拉刷新');
assert.equal(renderer.root.findAllByType('Button')
  .filter(node => node.props.accessibilityLabel !== '查看封面').length, 0, '空列表不提供替 AI 发布的按钮');
assert.equal(renderer.root.findByType('SpaceMediaImage').props.mediaAssetId, 'ai-space-cover', '朋友圈显示助手资料中的空间封面');
assert.equal(renderer.root.findAllByType('SpaceDefaultImage').length, 0);
assert.equal(profileReads, readsBeforeAI, 'AI 封面变更仍不读取用户封面');
await act(async () => { renderer.unmount(); });

// 列表与详情共用的帖子条目按作者身份显示默认头像，不按姓名或当前用户猜身份。
const avatarTheme = load('src/shared/theme/themes/defaultLight.ts', {}).defaultLightTheme;
const avatarThemeApi = { useTheme: () => avatarTheme, useThemedStyles: factory => factory(avatarTheme), ThemedSurface: 'Surface' };
const avatarNative = { ...nativeUI, Image: 'Image' };
const avatarConstants = load('src/shared/avatar/avatarConstants.ts', {});
const avatarSources = load('src/shared/avatar/resolveAvatarSource.ts', {
  '@shared': { DEFAULT_SELF_NAME: '用户' },
  './avatarRegistry': { getDefaultAIAvatarAsset: () => 101, getDefaultUserAvatarAsset: () => 102, getDefaultGroupAvatarAsset: () => 103 },
});
const AvatarImage = load('src/shared/ui/AvatarImage.tsx', {
  react: React, 'react-native': avatarNative, '@shared/theme': avatarThemeApi,
  '@shared/avatar/avatarConstants': avatarConstants,
}).default;
const avatarDependencies = { react: React, '@shared/avatar/avatarConstants': avatarConstants,
  '@shared/avatar/resolveAvatarSource': avatarSources, './AvatarImage': AvatarImage };
const avatars = {
  AIAvatar: load('src/shared/ui/AIAvatar.tsx', avatarDependencies).default,
  UserAvatar: load('src/shared/ui/UserAvatar.tsx', avatarDependencies).default,
};
const icons = load('src/features/moments/presentation/momentItem/icons.tsx', {
  react: React, '@expo/vector-icons': { Ionicons: 'Icon' }, '@shared/ui': avatars, '@shared/theme': avatarThemeApi,
});
const openedProfiles = [];
const mediaManagementCalls = [];
const MediaViewer = load('src/features/moments/presentation/MomentMediaViewerModal.tsx', {
  react: React,
  'react-native': { ...avatarNative, Modal: 'Modal', TextInput: 'TextInput' },
  '@shared/ui': {
    showAppDialog: noop,
    // 查看器只负责容器与手势；直接渲染业务 footer，保持原有动作入口断言。
    ImageViewerModal: ({ footer }) => (footer ? footer(0) : null),
  },
  '@features/media': { resolveMediaAsset: async mediaAssetId => ({ localUri: `file://${mediaAssetId}` }) },
  '../application/MomentMediaAnalysis': { MAX_MOMENT_MEDIA_ANALYSIS_LENGTH: 4000 },
  '../presentationFacade': {
    retryMomentMediaAnalysis: async id => { mediaManagementCalls.push(['retry', id]); return { success: true }; },
    saveMomentMediaAnalysis: async (id, text) => { mediaManagementCalls.push(['save', id, text]); },
  },
}).default;
const MomentItem = load('src/features/moments/presentation/MomentItem.tsx', {
  react: React, 'react-native': avatarNative, '@shared/theme': avatarThemeApi,
  '@shared/ui': { showAppDialog: noop }, '@features/profile': { SELF_USER_PROFILE_ID: 'self' },
  '@features/media': { MediaAssetImage: 'AssetImage' }, 'lucide-react-native': { MapPin: 'Icon', Share2: 'Icon' },
  './MomentNavigation': { useMomentNavigation: () => ({ openAssistantProfile: id => openedProfiles.push(id) }) },
  './momentItem/icons': icons,
  './momentItem/formatters': load('src/features/moments/presentation/momentItem/formatters.ts', {}),
  './momentItem/permissions': load('src/features/moments/presentation/momentItem/permissions.ts', {}),
  './momentItem/styles': { createMomentItemStyles: () => ({}) },
  './momentItem/modals': { AIManagerModal: () => null, CommentInputModal: () => null, MoreMenuModal: () => null },
  './momentActionFeedback': {}, './MomentAudienceDraft': { describeMomentVisibility: () => null },
  './MomentMediaViewerModal': MediaViewer,
}).default;
for (const detail of [false, true]) {
  const item = { id: 'post', actorType: 'ai', actorId: 'agent-ai', assistantId: 'assistant-ai', userName: '同名作者',
    avatar: null, content: '正文', createdAt: '', media: [], likes: [], comments: [], locationLabel: null, audienceMode: 'all' };
  const renderItem = value => React.createElement(MomentItem, { item: value, detail });
  await act(async () => { renderer = create(renderItem(item)); });
  await act(async () => renderer.update(renderItem({ ...item, createdAt: '2026-11-01T00:00:00.000Z', editedAt: '2026-11-02T00:00:00.000Z' })));
  assert.ok(renderer.root.findAllByType('Text').some(node => JSON.stringify(node.props.children).includes('已编辑')), '列表和详情展示原帖编辑标记');
  assert.equal(renderer.root.findByType('Image').props.source, 101, `${detail ? '详情' : '列表'}中的 AI 使用 AI 默认头像`);
  await act(async () => renderer.root.findAllByType('Button').find(node => node.props.accessibilityLabel === '打开同名作者的个人主页').props.onPress());
  assert.equal(openedProfiles.at(-1), 'assistant-ai', '头像仍打开原作者主页');
  await act(async () => renderer.update(renderItem({ ...item, assistantId: null })));
  assert.equal(renderer.root.findByType('Image').props.source, 101, '已删除 AI 仍按原作者身份使用默认头像');
  assert.equal(renderer.root.findAllByType('Button').filter(node => node.props.accessibilityLabel === '打开同名作者的个人主页').length, 0);
  for (const actorType of ['user', 'ai']) {
    const author = { ...item, actorType, actorId: actorType === 'user' ? 'self' : 'agent-ai', assistantId: null };
    const expectedDefault = actorType === 'ai' ? 101 : 102;
    await act(async () => renderer.update(renderItem(author)));
    assert.equal(renderer.root.findByType('Image').props.source, expectedDefault, '作者身份改变时切换对应默认头像');
    await act(async () => renderer.update(renderItem({ ...author, avatar: 'file:///custom.jpg' })));
    assert.deepEqual(renderer.root.findByType('Image').props.source, { uri: 'file:///custom.jpg' }, '自定义头像优先');
    await act(async () => renderer.root.findByType('Image').props.onError());
    assert.equal(renderer.root.findByType('Image').props.source, expectedDefault, '自定义头像加载失败也使用对应身份的默认图');
  }
  await act(async () => renderer.unmount());
}
// 列表与详情打开用户或 AI 的图片，都能用同一查看器重识别和编辑描述。
const originalAnimationFrame = globalThis.requestAnimationFrame;
globalThis.requestAnimationFrame = callback => { callback(); return 0; };
for (const detail of [false, true]) {
  for (const actorType of ['user', 'ai']) {
    let mediaUpdates = 0;
    const media = { id: `${actorType}-media`, mediaAssetId: 'shared-image', analysisStatus: 'completed',
      analysisText: '模型识别的原描述', analysisSource: 'model' };
    const item = { id: `${actorType}-post`, actorType, actorId: actorType === 'user' ? 'self' : 'agent-ai',
      userName: '作者', avatar: null, content: '带图时刻', createdAt: '', media: [media], likes: [], comments: [], audienceMode: 'all' };
    await act(async () => { renderer = create(React.createElement(MomentItem, { item, detail, onMediaUpdated: () => { mediaUpdates++; } })); });
    await act(async () => renderer.root.findByType('AssetImage').parent.props.onPress());
    const action = label => renderer.root.findAllByType('Button')
      .find(button => button.findAllByType('Text').some(text => text.children.join('') === label));
    assert.ok(action('重新识别'), `${actorType} 发布的图片提供重新识别入口`);
    assert.ok(action('编辑描述'), `${actorType} 发布的图片提供编辑描述入口`);
    await act(async () => action('重新识别').props.onPress());
    assert.deepEqual(mediaManagementCalls.at(-1), ['retry', media.id]);
    await act(async () => action('编辑描述').props.onPress());
    assert.equal(renderer.root.findByType('TextInput').props.value, '模型识别的原描述');
    await act(async () => renderer.root.findByType('TextInput').props.onChangeText('用户校正后的描述'));
    await act(async () => action('保存').props.onPress());
    assert.deepEqual(mediaManagementCalls.at(-1), ['save', media.id, '用户校正后的描述']);
    assert.equal(mediaUpdates, 2, '重新识别和编辑保存后都刷新所属时刻');
    await act(async () => renderer.unmount());
  }
}
// 消息页加载后才消费，跳转原帖再返回仍持有同一份列表。
const batch = deferred();
const acknowledged = [];
const selected = [];
let loads = 0;
const Inbox = load('src/features/moments/presentation/MomentInboxScreen.tsx', {
  react: React, 'react-native': { ...nativeUI, Pressable: 'Pressable', FlatList: ({ data, renderItem }) =>
    data.map(item => React.createElement(React.Fragment, { key: item.seq }, renderItem({ item }))) },
  'react-native-safe-area-context': { SafeAreaView: 'SafeArea' },
  'lucide-react-native': { Heart: 'Heart' },
  '@shared/ui': { AIAvatar: 'Avatar', Button: 'Button', EmptyState: 'Empty', NavigationHeader: 'Header' },
  '@shared/theme': { useTheme: () => ({ colors: { ...theme.colors, border: {}, feedback: {} } }) },
  '../presentationFacade': {
    loadUserInbox: () => { loads++; return batch.promise; },
    consumeUserInbox: async sequences => { acknowledged.push(sequences); },
  },
  './momentItem/formatters': { formatTime: () => '刚刚' },
}).default;
const inboxScreen = () => React.createElement(Inbox, { onBack: noop, onOpen: (...args) => selected.push(args) });
await act(async () => { renderer = create(inboxScreen()); });
assert.deepEqual(acknowledged, []);
await act(async () => batch.resolve([
  { seq: 41, actor: { displayName: 'A' }, eventType: 'reply_to_your_comment', content: '回应正文', quote: '评论原文', momentId: 'p', commentId: 'c' },
  { seq: 38, actor: { displayName: 'B' }, eventType: 'like_on_your_moment', quote: '', momentId: 'q', commentId: null },
]));
assert.deepEqual(acknowledged, [[41, 38]]);
await act(async () => renderer.root.findAllByType('Pressable')[0].props.onPress());
assert.deepEqual(selected, [['p', 'c']]);
await act(async () => renderer.update(inboxScreen()));
assert.equal(loads, 1);
assert.equal(acknowledged.length, 1);
for (const text of ['[图片]', '评论原文', '回应正文']) {
  assert.ok(renderer.root.findAllByType('Text').some(node => node.props.children === text));
}
await act(async () => renderer.unmount());

const MentionCandidateList = load('src/shared/ui/MentionCandidateList.tsx', {
  react: React, 'react-native': { ...nativeUI, ScrollView: 'Scroll' },
  './AIAvatar': 'Avatar', '@shared/theme': { useThemedStyles: makeStyles => makeStyles(theme) },
}).default;
const candidates = [
  { agentId: 'a', displayName: '同名', avatar: null },
  { agentId: 'b', displayName: '同名', avatar: null },
  { agentId: 'c', displayName: 'Kimi', avatar: null },
];
const mentionModule = load('src/features/moments/presentation/MomentMentions.tsx', {
  react: React, '@shared/ui': { MentionCandidateList },
  '../presentationFacade': { listMentionCandidates: async () => candidates },
});
let selection;
function MentionProbe({ audience }) {
  const [text, setText] = React.useState('');
  selection = mentionModule.useMomentMentions(text, setText);
  return React.createElement(mentionModule.MomentMentions, { mentions: selection, audience });
}
const names = () => renderer.root.findAllByType('Text').map(node => node.children.join(''));
await act(async () => { renderer = create(React.createElement(MentionProbe)); });
await act(async () => selection.change('看看 @IM'));
assert.deepEqual(names(), ['Kimi'], '按名称片段搜索，忽略大小写');
await act(async () => renderer.update(React.createElement(MentionProbe, {
  audience: { mode: 'selected', viewerAgentIds: ['a', 'b'] },
})));
assert.deepEqual(names(), ['没有可点名的 AI'], '切换可见范围后即时排除不可见成员');
await act(async () => selection.change('看看 @'));
assert.deepEqual(names(), ['同名', '同名']);
await act(async () => renderer.root.findAllByType('Button')[1].props.onPress());
assert.deepEqual(selection.ids, ['b']);
await act(async () => selection.change('看看 @同名 @'));
assert.deepEqual(names(), ['同名'], '排除已点名成员，仍可选择另一位同名成员');
await act(async () => selection.change('看看 @同名 '));
await act(async () => selection.change('过来看看 @同名 '));
assert.deepEqual(selection.ids, ['b'], '编辑前文时保持点名对象');
await act(async () => selection.change('过来看看 @同 '));
assert.deepEqual(selection.ids, [], '删改点名文本会撤销点名');
await act(async () => selection.change('过来看看 @同名 '));
assert.deepEqual(selection.ids, [], '纯手打不根据名称猜测身份');
await act(async () => renderer.unmount());

globalThis.requestAnimationFrame = originalAnimationFrame;
console.log('Moments 图片加载状态 / 首屏暂存态 / 保活封面复用与更新 / 帖子作者头像 / 用户与 AI 图片描述管理验证通过。');
