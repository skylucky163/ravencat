/** 覆盖全局开关、个人节奏、日程选择与最近活动的导航边界。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import React from 'react';
import { act, create } from 'react-test-renderer';
import ts from 'typescript';

const require = createRequire(import.meta.url);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function load(file, mocks) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  new Function('require', 'module', 'exports', code)(id => {
    if (id === 'react' || id === 'react/jsx-runtime') return require(id);
    assert.ok(Object.hasOwn(mocks, id), `${file}: 缺少依赖 ${id}`);
    return mocks[id];
  }, module, module.exports);
  return module.exports;
}

const available = {
  id: 'a', agentId: 'agent-a', name: '枫渡', nickname: null, avatar: null,
  model: 'chat-model', isBlocked: false, canonicalConversationId: 'conversation-a',
};
const second = { ...available, id: 'b', agentId: 'agent-b', name: '鸦鸦', model: '' };
const candidates = [available, second];
let rhythm = { enabled: true, naturalMinutes: 1440 };
let desiredEnabled = false;
const activationCalls = [];
const settings = {
  quietHoursEnabled: true,
  quietHoursStartMinutes: 23 * 60,
  quietHoursEndMinutes: 8 * 60,
  userScreenCaptureBlacklist: [],
  followUpEnabled: false,
  stopFollowUpOnManualMessage: true,
  followUpIntervalMinutes: 10,
  followUpMaxSilentCount: 3,
};
const native = {
  ActivityIndicator: 'ActivityIndicator', RefreshControl: 'RefreshControl', ScrollView: 'ScrollView',
  Text: 'Text', TouchableOpacity: 'TouchableOpacity', View: 'View',
  AppState: { addEventListener: () => ({ remove() {} }) },
  BackHandler: { addEventListener: () => ({ remove() {} }) },
  InteractionManager: { runAfterInteractions: callback => { callback(); return { cancel() {} }; } },
};
const theme = {
  colors: { brand: { primary: '#123456' }, text: { tertiary: '#777777' } },
  effects: { glass: { enabled: true } },
};
const sharedTheme = {
  ThemedSurface: 'ThemedSurface',
  useTheme: () => theme,
  useThemedStyles: () => ({}),
};
const sharedUI = {
  AIAvatar: 'AIAvatar', AIInfoCard: 'AIInfoCard', Button: 'Button', EmptyState: 'EmptyState',
  ToggleField: 'ToggleField', ToggleDetailRow: 'ToggleDetailRow', NumberField: 'NumberField',
  KeyboardAvoidingContainer: 'KeyboardAvoidingContainer',
  ModalSheet: props => props.visible ? React.createElement('ModalSheet', props, props.children) : null,
};
const focus = { useFocusEffect: callback => React.useEffect(callback, [callback]) };
const autoSaveModules = {
  '@shared/ui/useAutoSaveDraft': load('src/shared/ui/useAutoSaveDraft.ts', {
    'react-native': native,
    'expo-router': focus,
    './AutoSaveDraftEditor': load('src/shared/ui/AutoSaveDraftEditor.ts', {}),
  }),
  '@shared/ui/AutoSaveErrors': { AutoSaveErrors: 'AutoSaveErrors' },
};
const icons = {
  ChevronRight: 'ChevronRight', ChevronDown: 'ChevronDown', ChevronUp: 'ChevronUp',
};
const navigation = { default: 'NavigationHeader', __esModule: true };
const safeArea = { SafeAreaView: 'SafeAreaView' };
const { default: CompanionEntryCard } = load('src/features/companion/presentation/CompanionEntryCard.tsx', {
  react: React,
  'react-native': native,
  'lucide-react-native': icons,
  '@shared/theme': sharedTheme,
  './CompanionSettingsShared.styles': { createStyles: () => ({}) },
});

class CompanionError extends Error {
  constructor(code, message, cause) {
    super(message, { cause });
    this.code = code;
  }
}
const application = {
  activateCompanionProductState: async () => { activationCalls.push('global'); desiredEnabled = true; },
  CompanionError,
  disableCompanionProductState: async () => { desiredEnabled = false; },
  getCompanionNotificationDiagnostics: async () => ({
    postNotificationsGranted: true, notificationsEnabled: true, channelImportance: 3,
  }),
  loadCompanionProductState: async () => ({
    settings,
    state: { activationStatus: desiredEnabled ? 'enabled' : 'disabled', desiredEnabled, lastFailureCode: null },
  }),
  normalizeCompanionErrorCode: code => code,
  requestCompanionNotificationPermission: async () => true,
  resolveCompanionErrorMessage: code => code,
  updateCompanionProductSettings: async updates => {
    productUpdates.push(updates);
    Object.assign(settings, updates);
    return { ...settings };
  },
};
const productUpdates = [];
const longingDomain = load('src/features/companion/domain/Longing.ts', {});
const longingStyles = { createLongingStyles: () => ({}) };
const assistantList = load('src/features/companion/presentation/CompanionAssistantList.tsx', {
  'react-native': native, 'lucide-react-native': icons, '@shared/ui': sharedUI, '@shared/theme': sharedTheme,
  '@features/assistants': { getAssistantDisplayName: assistant => assistant.name },
  '../domain/Longing': longingDomain,
  './LongingScreen.styles': longingStyles,
});
const engine = {
  getLongingSettings: async () => rhythm,
  updateLongingSettings: async patch => { rhythm = { ...rhythm, ...patch }; },
};
const followUpSettings = load('src/features/companion/presentation/CompanionFollowUpSettings.tsx', {
  react: React,
  'react-native': native,
  '@shared/theme': sharedTheme,
  '@shared/ui': sharedUI,
  '../domain/CompanionSettings': {
    isFollowUpMaxSilentCount: value => Number.isInteger(value) && value >= 1 && value <= 20,
    MIN_FOLLOW_UP_MAX_SILENT_COUNT: 1,
    MAX_FOLLOW_UP_MAX_SILENT_COUNT: 20,
  },
  '../domain/AIScheduleTiming': { isFollowUpInterval: value => Number.isInteger(value) && value >= 2 && value <= 43200 },
  ...autoSaveModules,
  './CompanionSettingsShared.styles': { createStyles: () => ({}) },
});
const { default: Screen } = load('src/features/companion/presentation/CompanionSettingsScreen.tsx', {
  'lucide-react-native': icons,
  '@features/assistants': {
    getAssistantDisplayName: assistant => assistant.name,
    listAIAssistantSummaries: async () => candidates,
  },
  './CompanionFollowUpSettings': followUpSettings,
  ...autoSaveModules,
  './CompanionEntryCard': { default: CompanionEntryCard, __esModule: true },
  '@shared/theme': sharedTheme,
  '@shared/ui': sharedUI,
  '@shared/ui/NavigationHeader': navigation,
  'react-native': native,
  'react-native-safe-area-context': safeArea,
  '../application': application,
  '../application/LongingEngine': engine,
  './CompanionControls': { QuietHoursWheel: 'QuietHoursWheel' },
  './CompanionSettingsShared.styles': { createStyles: () => ({}) },
});

let renderer;
const textWithin = node => node.findAllByType('Text').map(text => {
  const children = typeof text.children === 'function' ? [] : text.children;
  return children.map(child => typeof child === 'string' ? child : '').join(' ');
}).join(' ');
const toggleRow = title => renderer.root.findAllByType('ToggleDetailRow').find(node => node.props.title === title);
const scheduleToggle = () => toggleRow('AI 日程');
const numberField = label => renderer.root.findAllByType('NumberField').find(node => node.props.label === label).props;

try {
  let openedScreen = null;
  await act(async () => {
    renderer = create(React.createElement(Screen, {
      onBack() {},
      onOpenScreen: screen => { openedScreen = screen; },
    }));
  });

  assert.doesNotMatch(textWithin(renderer.root), /枫渡|鸦鸦|主理 AI|各位 AI/);
  assert.match(textWithin(renderer.root), /通用设置.*窥屏黑名单.*最近活动/);
  assert.ok(renderer.root.findAllByType('ToggleField').some(node => node.props.label === '未回复时继续跟进'));
  const stopOnSend = () => renderer.root.findAllByType('ToggleField').find(node => node.props.label === '发消息就停止跟进').props;
  assert.equal(stopOnSend().value, true);
  assert.match(stopOnSend().hint, /手动召唤模式.*「好的」.*点召唤/u);
  await act(async () => { stopOnSend().onValueChange(false); });
  assert.equal(settings.stopFollowUpOnManualMessage, false);
  assert.equal(stopOnSend().value, false);
  const silence = () => numberField('连续沉默后结束跟进（次）');
  const interval = () => numberField('跟进间隔（分钟）');
  assert.equal(interval().value, '10');
  assert.match(interval().hint, /AI 可提前结束本次跟进/u);
  assert.equal(silence().value, '3');
  assert.match(silence().hint, /1–20 次.*只有思考.*失败和中断不计/u);
  await act(async () => { silence().onChangeText('21'); silence().onBlur(); });
  assert.equal(settings.followUpMaxSilentCount, 3);
  assert.match(silence().error, /1–20 次/u);
  await act(async () => { silence().onChangeText('5'); silence().onBlur(); });
  assert.equal(settings.followUpMaxSilentCount, 5);
  assert.deepEqual(productUpdates.at(-1), { followUpMaxSilentCount: 5 });
  assert.equal(silence().value, '5');
  assert.equal(renderer.root.findAllByType('ModalSheet').length, 0);
  await act(async () => { interval().onChangeText('15'); });
  assert.equal(settings.followUpIntervalMinutes, 10, '编辑过程不保存中间值');
  await act(async () => { toggleRow('思念引擎').props.onValueChange(false); });
  assert.equal(rhythm.enabled, false);
  await act(async () => { toggleRow('思念引擎').props.onOpenDetail(); });
  assert.equal(openedScreen, 'longing');
  assert.deepEqual(productUpdates.at(-1), { followUpIntervalMinutes: 15 }, '导航前提交行内草稿');
  await act(async () => { scheduleToggle().props.onOpenDetail(); });
  assert.equal(openedScreen, 'schedules');
  assert.equal(renderer.root.findAllByType('ModalSheet').length, 0, '点日程直接进入总览');
  assert.equal(renderer.root.findByType('NavigationHeader').props.title, '日程与主动联系');
  assert.equal(renderer.root.findByType('NavigationHeader').props.includeTopInset, true);
  assert.ok(renderer.root.findAllByType('ThemedSurface').some(node => node.props.variant === 'card'));
  assert.equal(scheduleToggle().props.disabled, false, '总开关不依赖主理身份');

  await act(async () => {
    renderer.root.findAllByType('TouchableOpacity')
      .find(node => node.props.accessibilityLabel === '最近活动').props.onPress();
  });
  assert.equal(openedScreen, 'recent');

  const activateOriginal = application.activateCompanionProductState;
  let releaseActivation;
  application.activateCompanionProductState = () => {
    activationCalls.push('global');
    return new Promise(resolve => { releaseActivation = () => { desiredEnabled = true; resolve(); }; });
  };
  await act(async () => { scheduleToggle().props.onValueChange(true); });
  assert.equal(scheduleToggle().props.value, true, '开启过程中开关先展示目标状态');
  assert.equal(scheduleToggle().props.disabled, true, '开启中的开关只禁用自己');
  assert.equal(textWithin(renderer.root).includes('取消开启'), false, '开启 AI 日程不出现取消开启入口');
  assert.equal(toggleRow('思念引擎').props.disabled, false, '开启 AI 日程不禁用其他开关');
  assert.equal(renderer.root.findAllByType('ToggleField').find(node => node.props.label === '启用勿扰').props.disabled, false, '开启 AI 日程不禁用勿扰开关');
  await act(async () => { releaseActivation(); });
  assert.deepEqual(activationCalls, ['global']);
  assert.equal(scheduleToggle().props.disabled, false);
  application.activateCompanionProductState = activateOriginal;

  let releaseLonging;
  engine.updateLongingSettings = patch => new Promise(resolve => {
    releaseLonging = () => { rhythm = { ...rhythm, ...patch }; resolve(); };
  });
  await act(async () => { toggleRow('思念引擎').props.onValueChange(true); });
  assert.equal(toggleRow('思念引擎').props.disabled, true, '保存中的开关只禁用自己');
  assert.equal(scheduleToggle().props.disabled, false, '操作其他开关时 AI 日程不被禁用');
  assert.equal(renderer.root.findAllByType('ToggleField').find(node => node.props.label === '启用勿扰').props.disabled, false, '操作其他开关时勿扰开关不被禁用');
  await act(async () => { releaseLonging(); });
  assert.equal(toggleRow('思念引擎').props.value, true);
  engine.updateLongingSettings = async patch => { rhythm = { ...rhythm, ...patch }; };
  rhythm = { ...rhythm, enabled: false };
  await act(async () => { renderer.unmount(); });

  let personal = {
    naturalMinutes: null,
    items: [
      { id: 'item-active', text: '等面试结果', link: { type: 'memory', id: 'm1' } },
      { id: 'item-used', text: '昨晚的约定', used: true },
    ],
    weights: { moment: 10, mail: 10, expectation: 15, date: 30 },
  };
  const entry = { aiId: 'a', at: '2027-01-02T12:00:00.000Z', status: 'completed', proof: { terminalCode: 'COMPLETED' } };
  const mocks = {
    '@react-navigation/native': focus,
    'react-native': { ...native, FlatList: props => React.createElement('View', null, props.ListHeaderComponent,
      ...props.data.map((item, index) => React.createElement(React.Fragment, { key: item.id }, props.renderItem({ item, index }))),
      props.ListFooterComponent) },
    'react-native-safe-area-context': safeArea,
    'lucide-react-native': { ...icons, Check: 'Check', Heart: 'Heart', CalendarClock: 'CalendarClock', MessageCircle: 'MessageCircle' },
    '@features/assistants': { getAssistantDisplayName: ai => ai.name, listAIAssistantSummaries: async () => candidates },
    '@shared/theme': sharedTheme, '@shared/ui': sharedUI, '@shared/ui/NavigationHeader': navigation,
    ...autoSaveModules,
    './CompanionSettingsShared.styles': { createStyles: () => ({}) },
    './LongingScreen.styles': longingStyles,
    './CompanionAssistantList': assistantList,
    './proactiveLifeViewModel': { formatProactiveLifeFullDateTime: value => value },
    '../domain/Longing': longingDomain,
    '../application/LongingEngine': {
      ...engine,
      listLongingProfiles: async () => [{
        aiId: 'a',
        disabled: Boolean(personal.disabled),
        naturalMinutes: personal.naturalMinutes,
        activeItemCount: 1,
        running: false,
      }],
      inspectLonging: async id => {
        assert.equal(id, 'a');
        return { state: { preferences: personal, settings: { enabled: rhythm.enabled && !personal.disabled, naturalMinutes: rhythm.naturalMinutes } },
          score: { ready: true, time: 90, extra: 15, score: 100 },
          deferredReview: { until: '2027-01-02T12:15:00.000Z', reason: 'schedule_pending' } };
      },
      configureLonging: async (id, patch) => { assert.equal(id, 'a'); personal = { ...personal, ...patch }; },
      recentActivities: async id => {
        assert.equal(id, 'a');
        return { hasMore: false, items: [
          { ...entry, id: '1', runId: 'r1', source: 'longing', summary: '新时刻', actions: ['看了时刻'] },
          { ...entry, id: '2', runId: 'r2', source: 'scheduled', summary: '提醒吃饭', actions: [],
            proof: { ...entry.proof, firstVisibleAt: entry.at } },
          { ...entry, id: '3', runId: 'r3', source: 'scheduled', summary: '查看近况', actions: ['查看了朋友圈', '读取了两封邮件'],
            proof: { ...entry.proof, firstVisibleAt: null, silentReason: '她刚刚说自己在开会，\n等她忙完了再找她吧。' } },
          { ...entry, id: '4', runId: 'r4', source: 'unanswered', summary: '继续等待', actions: [],
            proof: { ...entry.proof, firstVisibleAt: null, silentReason: null } },
        ] };
      },
    },
  };
  const Longing = load('src/features/companion/presentation/LongingScreen.tsx', mocks).default;
  await act(async () => { renderer = create(React.createElement(Longing, { onBack() {}, onChoose() {} })); });
  assert.equal(renderer.root.findAllByType('ToggleField').length, 0);
  const globalHeaderHelp = renderer.root.findByType('NavigationHeader').props.help;
  assert.ok(globalHeaderHelp?.sections.some(section => section.body.includes('没有其他牵挂时')));
  assert.ok(globalHeaderHelp?.sections.some(section => section.body.includes('1 分钟冷静期')));
  assert.doesNotMatch(textWithin(renderer.root), /没有其他牵挂时|1 分钟冷静期/u, '长说明收纳进顶栏帮助');
  assert.match(textWithin(renderer.root), /默认自然积满时间.*单独调整.*2 位 AI.*枫渡.*1 项牵挂.*跟随默认.*鸦鸦.*未配置模型/u);
  const rowWith = label => renderer.root.findAllByType('TouchableOpacity').find(node => textWithin(node).includes(label));
  const minutesInput = () => numberField('自然积满时间（分钟）');
  assert.equal(renderer.root.findAllByType('NumberField').length, 1);
  assert.equal(minutesInput().value, '1440');
  assert.match(minutesInput().hint, /24 小时/u);
  await act(async () => { minutesInput().onChangeText('1441'); minutesInput().onBlur(); });
  assert.equal(rhythm.naturalMinutes, 1440);
  assert.match(minutesInput().error, /5–1440 分钟/u);
  await act(async () => { minutesInput().onChangeText('60'); minutesInput().onBlur(); });
  assert.equal(rhythm.naturalMinutes, 60);
  assert.equal(minutesInput().value, '60');
  await act(async () => { renderer.unmount(); });
  await act(async () => { renderer = create(React.createElement(Longing, { aiId: 'a', onBack() {}, onChoose() {} })); });
  const personalHeaderHelp = renderer.root.findByType('NavigationHeader').props.help;
  assert.ok(personalHeaderHelp?.sections.some(section => section.title.includes('个人开关')));
  assert.doesNotMatch(textWithin(renderer.root), /没有其他牵挂时|1 分钟冷静期/u);
  assert.match(textWithin(renderer.root), /1 项生效.*等面试结果.*关联记忆.*生效中.*昨晚的约定.*已计入/u);
  const toggle = () => renderer.root.findByType('ToggleField').props;
  assert.equal(toggle().label, '启用枫渡的思念引擎');
  assert.equal(toggle().value, true);
  assert.match(toggle().hint, /总开关已关闭/);
  assert.doesNotMatch(textWithin(renderer.root), /鸦鸦|默认自然积满时间|当前思念值/);
  await act(async () => { toggle().onValueChange(false); });
  assert.equal(personal.disabled, true);
  assert.equal(toggle().value, false);
  await act(async () => { toggle().onValueChange(true); });
  assert.equal(personal.disabled, false);
  assert.equal(toggle().value, true);
  assert.equal(minutesInput().value, '');
  assert.equal(minutesInput().placeholder, '60');
  assert.match(minutesInput().hint, /跟随默认（1 小时）/u);
  await act(async () => { minutesInput().onChangeText('20'); minutesInput().onBlur(); });
  assert.equal(personal.naturalMinutes, 20);
  assert.equal(minutesInput().value, '20');
  assert.deepEqual(rhythm, { enabled: false, naturalMinutes: 60 });
  rhythm.enabled = true;
  await act(async () => { renderer.root.findAllByType('Button').find(node => node.props.title === '跟随默认').props.onPress(); });
  assert.equal(personal.naturalMinutes, null);
  assert.match(textWithin(renderer.root), /AI 日程或未回复跟进优先处理.*12:15.*再次检查/u);
  await act(async () => { toggle().onValueChange(false); });
  assert.doesNotMatch(textWithin(renderer.root), /当前思念值|再次检查/u);
  assert.equal(rhythm.enabled, true);
  await act(async () => { renderer.unmount(); });

  const Recent = load('src/features/companion/presentation/RecentActivityScreen.tsx', mocks).default;
  await act(async () => {
    renderer = create(React.createElement(Recent, { aiId: 'a', onBack() {} }));
  });
  assert.match(textWithin(renderer.root), /未发私聊.*思念唤醒.*看了时刻.*已发私聊.*日程唤醒/);
  assert.match(textWithin(renderer.root), /选择了静默.*查看近况.*查看了朋友圈.*读取了两封邮件.*TA 选择了静默/u);
  assert.doesNotMatch(textWithin(renderer.root), /她刚刚说自己在开会/u, '静默理由默认折叠');
  assert.match(textWithin(renderer.root), /未发私聊.*未回复跟进.*继续等待/u, '未发私聊与明确选择静默区分');
  assert.doesNotMatch(textWithin(renderer.root), /思念引擎|鸦鸦/);
  await act(async () => { rowWith('TA 选择了静默').props.onPress(); });
  assert.match(textWithin(renderer.root), /她刚刚说自己在开会/u);
  assert.match(textWithin(renderer.root), /等她忙完了再找她吧/u);
  await act(async () => { rowWith('TA 选择了静默').props.onPress(); });
  assert.doesNotMatch(textWithin(renderer.root), /她刚刚说自己在开会/u);
  assert.equal(rowWith('思念唤醒'), undefined, '思念活动条目不可点击跳转');
  assert.equal(rowWith('日程唤醒'), undefined, '日程活动条目不可点击跳转');
  await act(async () => { renderer.unmount(); });

  const { SegmentedTabs } = load('src/shared/ui/SegmentedTabs.tsx', {
    'react-native': native, '@shared/theme': sharedTheme,
  });
  const Timeline = load('src/features/companion/presentation/ScheduleTimelineScreen.tsx', {
    ...mocks, '@shared/ui': { ...sharedUI, SegmentedTabs },
    'react-native': { ...native, FlatList: ({ data = [], renderItem }) => React.createElement('View', null,
      data.map((item, index) => React.createElement(React.Fragment, { key: item.item.sourceId }, renderItem({ item, index })))) },
    './AIScheduleDetailContent': { __esModule: true, default: 'AIScheduleDetailContent' },
    './proactiveLifeViewModel': load('src/features/companion/presentation/proactiveLifeViewModel.ts', {}),
    '../application/ProactiveLifeReadQueries': { listScheduleTimeline: async ({ period }) => ({
      nextCursor: null, items: period === 'future' ? [
        { kind: 'future', item: { sourceId: 'a1', ownerAIId: 'a', plannedAt: entry.at, summary: '晚饭提醒', triggerKind: 'scheduled' } },
        { kind: 'future', item: { sourceId: 'b1', ownerAIId: 'b', plannedAt: entry.at, summary: '旅行出发', triggerKind: 'scheduled' } },
      ] : [{ kind: 'history', item: { sourceId: 'b2', ownerAIId: 'b', plannedAt: entry.at, summary: '确认近况',
        triggerKind: 'unanswered', completionDisposition: 'interrupted' } }],
    }) },
  }).default;
  await act(async () => { renderer = create(React.createElement(Timeline, { onBack() {} })); });
  assert.match(textWithin(renderer.root), /未来日程.*日程记录.*晚饭提醒.*枫渡.*旅行出发.*鸦鸦/u);
  await act(async () => { rowWith('日程记录').props.onPress(); });
  assert.match(textWithin(renderer.root), /确认近况.*鸦鸦.*未回复跟进.*中断/u);
  assert.doesNotMatch(textWithin(renderer.root), /晚饭提醒|旅行出发/u);
  await act(async () => { rowWith('确认近况').props.onPress(); });
  assert.equal(renderer.root.findByType('AIScheduleDetailContent').props.scheduleId, 'b2');
  assert.equal(renderer.root.findByType('AIScheduleDetailContent').props.ownerAIId, 'b');
  console.log('通过：日程总览、全局与个人思念设置、连续沉默设置、静默理由折叠、跨来源最近活动和导航。');
} finally {
  if (renderer) await act(async () => { renderer.unmount(); });
}
