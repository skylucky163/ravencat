/** 验证独立通话设置页（截图归档开关、通话背景、通话铃声）、通话记录页纯列表展示与路由装配行为。 */
import assert from 'node:assert/strict';
import React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { act, create } from 'react-test-renderer';
import { loadTypeScriptModule } from '../helpers/load-typescript-module.mjs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const reactMocks = {
  react: { ...React, default: React },
  'react/jsx-runtime': jsxRuntime,
};

const tick = async () => {
  for (let count = 0; count < 20; count++) await Promise.resolve();
};

const backgrounds = new Map([
  ['ai', 'file:///ai-background.jpg'],
  ['other-ai', 'file:///other-background.jpg'],
]);
const backgroundReads = [];
const backgroundWrites = [];
const snapshotSaving = new Map([
  ['ai', false],
  ['other-ai', true],
]);
const snapshotReads = [];
const snapshotWrites = [];
let failSnapshotWrite = false;
const alerts = [];
const backgroundListeners = new Set();
let cancelCrop = false;

const imagePicker = {
  requestMediaLibraryPermissionsAsync: async () => ({ granted: true }),
  launchImageLibraryAsync: async (options) => {
    assert.equal(options.allowsEditing, true, '更换通话背景先进入裁剪');
    assert.deepEqual(options.aspect, [1080, 2400]);
    return cancelCrop
      ? { canceled: true, assets: null }
      : { canceled: false, assets: [{ uri: 'file:///cropped-background.jpg', width: 1080 }] };
  },
};

const cropping = loadTypeScriptModule('src/platform/device/pickCroppedImage.ts', {
  'react-native': { Dimensions: { get: () => ({ width: 360, height: 800, scale: 3 }) } },
  'expo-image-picker': imagePicker,
});

const { default: useCallBackgroundSettings } = loadTypeScriptModule(
  'src/features/calls/presentation/useCallBackgroundSettings.ts',
  {
    ...reactMocks,
    'expo-image-picker': imagePicker,
    '@shared/ui': { showAppDialog: (dialog) => alerts.push(dialog) },
    '@platform/device/DeviceMediaService': cropping,
    '../application/CallBackgroundSettings': {
      subscribeCallBackgroundChanged: (listener) => {
        backgroundListeners.add(listener);
        return () => backgroundListeners.delete(listener);
      },
      loadCallBackgroundUri: async (id) => {
        backgroundReads.push(id);
        return backgrounds.get(id) ?? null;
      },
      setCustomCallBackground: async (input) => {
        backgroundWrites.push(input);
        backgrounds.set(input.assistantId, input.sourceUri);
        for (const listener of backgroundListeners) listener(input.assistantId);
      },
      clearCallBackground: async (id) => {
        backgroundWrites.push({ clearedAssistantId: id });
        backgrounds.delete(id);
        for (const listener of backgroundListeners) listener(id);
      },
    },
  },
);

const theme = {
  colors: {
    background: { screen: '#f5f5f5' },
    brand: { primary: '#2563eb' },
    text: { primary: '#111', secondary: '#555', tertiary: '#888' },
    border: { light: '#ddd' },
    feedback: { error: '#dc2626' },
    chat: { screen: '#fff' },
  },
  spacing: { sm: 8, md: 12, lg: 16 },
  radius: { md: 10, lg: 16 },
};

const navigationMock = {
  useFocusEffect: (effect) => React.useEffect(effect, [effect]),
};

const callHistoryAppMock = {
  getCallHistorySnapshotSaving: async (id) => {
    snapshotReads.push(id);
    return snapshotSaving.get(id) ?? false;
  },
  setCallHistorySnapshotSaving: async (id, enabled) => {
    if (failSnapshotWrite) throw new Error('数据库写入失败');
    snapshotWrites.push([id, enabled]);
    snapshotSaving.set(id, enabled);
  },
  listCallHistory: async (id) => id === 'ai'
    ? [{ callId: 'call-1', title: '2026-12-21 12:00:00', startedAt: '2026-12-21T04:00:00.000Z', mediaMode: 'video' }]
    : [],
  renameCallHistory: async () => {},
  deleteCallHistory: async () => {},
};

const { default: CallSettingsScreen } = loadTypeScriptModule(
  'src/features/calls/presentation/CallSettingsScreen.tsx',
  {
    ...reactMocks,
    'react-native': {
      ScrollView: 'ScrollView',
      Text: 'Text',
      StyleSheet: { create: (styles) => styles, hairlineWidth: 0.5 },
    },
    '@react-navigation/native': navigationMock,
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    '@shared/theme': {
      ThemedSurface: 'ThemedSurface',
      useTheme: () => theme,
      useThemedStyles: (factory) => factory(theme),
    },
    '@shared/ui': {
      BackgroundPickerCard: 'BackgroundPickerCard',
      NavigationHeader: 'NavigationHeader',
      ToggleField: 'ToggleField',
      showAppDialog: (dialog) => alerts.push(dialog),
    },
    '../application/CallHistory': callHistoryAppMock,
    './CallRingtoneSettings': { default: 'CallRingtoneSettings' },
    './useCallBackgroundSettings': { default: useCallBackgroundSettings },
  },
);

const historyStyles = loadTypeScriptModule('src/features/calls/presentation/callHistoryStyles.ts', {
  'react-native': { StyleSheet: { create: (styles) => styles, hairlineWidth: 0.5 } },
});

const { default: CallHistoryScreen } = loadTypeScriptModule(
  'src/features/calls/presentation/CallHistoryScreen.tsx',
  {
    ...reactMocks,
    'react-native': {
      ActivityIndicator: 'ActivityIndicator',
      FlatList: ({ data, renderItem, ListHeaderComponent, ListEmptyComponent }) =>
        React.createElement(
          'FlatList',
          null,
          ListHeaderComponent,
          data.length ? data.map((item) => React.createElement(React.Fragment, { key: item.callId }, renderItem({ item }))) : ListEmptyComponent,
        ),
      Pressable: 'Pressable',
      Text: 'Text',
      View: 'View',
    },
    '@react-navigation/native': navigationMock,
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    'lucide-react-native': { Pencil: 'Pencil', Trash2: 'Trash2', Phone: 'Phone', Video: 'Video' },
    '@shared/theme': {
      ThemedSurface: 'ThemedSurface',
      useTheme: () => theme,
      useThemedStyles: (factory) => factory(theme),
    },
    '@shared/ui': {
      Button: 'Button',
      InputField: 'InputField',
      ModalSheet: 'ModalSheet',
      NavigationHeader: 'NavigationHeader',
      showAppDialog: (dialog) => alerts.push(dialog),
    },
    '../application/CallHistory': callHistoryAppMock,
    './callHistoryStyles': historyStyles,
  },
);

let renderer;
let backCount = 0;

try {
  await act(async () => {
    renderer = create(React.createElement(CallSettingsScreen, {
      assistantId: 'ai',
      onBack: () => { backCount++; },
    }));
  });
  await tick();

  assert.equal(renderer.root.findByType('NavigationHeader').props.title, '通话设置');
  assert.ok(renderer.root.findByType('NavigationHeader').props.help.sections.some((section) => section.title === '保存截图'));
  assert.equal(renderer.root.findByType('CallRingtoneSettings').props.assistantId, 'ai');
  assert.deepEqual(backgroundReads, ['ai']);
  assert.deepEqual(snapshotReads, ['ai']);

  const snapshotToggle = () => renderer.root.findByType('ToggleField');
  assert.equal(snapshotToggle().props.label, '保存 AI 获取的截图');
  assert.equal(snapshotToggle().props.value, false);
  assert.equal(snapshotToggle().props.disabled, false);

  await act(async () => { snapshotToggle().props.onValueChange(true); });
  await tick();
  assert.deepEqual(snapshotWrites.at(-1), ['ai', true]);
  assert.equal(snapshotToggle().props.value, true);

  failSnapshotWrite = true;
  await act(async () => { snapshotToggle().props.onValueChange(false); });
  await tick();
  assert.equal(snapshotToggle().props.value, true, '写入失败保留已保存状态');
  assert.equal(alerts.at(-1).title, '设置保存失败');
  failSnapshotWrite = false;

  const picker = () => renderer.root.findByType('BackgroundPickerCard');
  assert.equal(picker().props.title, '通话背景');
  assert.deepEqual(picker().props.previewSource, { uri: 'file:///ai-background.jpg' });

  await act(async () => { await picker().props.onPick(); });
  await tick();
  assert.equal(backgroundWrites.at(-1).assistantId, 'ai', '选图绑定通话设置页中的角色');
  assert.equal(backgroundWrites.at(-1).sourceUri, 'file:///cropped-background.jpg', '保存裁剪后的图片');
  assert.equal(backgroundWrites.at(-1).sourceWidth, 1080, '压缩使用裁剪后的宽度');
  assert.deepEqual(picker().props.previewSource, { uri: 'file:///cropped-background.jpg' });

  cancelCrop = true;
  await act(async () => { await picker().props.onPick(); });
  await tick();
  assert.equal(backgroundWrites.length, 1, '取消裁剪不写入、不替换现有通话背景');
  assert.equal(backgrounds.get('other-ai'), 'file:///other-background.jpg');

  await act(async () => {
    renderer.update(React.createElement(CallSettingsScreen, {
      assistantId: 'other-ai',
      onBack: () => { backCount++; },
    }));
  });
  await tick();
  assert.equal(backgroundReads.at(-1), 'other-ai', '切换角色后重新读取该角色背景');
  assert.equal(snapshotReads.at(-1), 'other-ai', '切换角色后重新读取该角色截图开关');
  assert.equal(snapshotToggle().props.value, true);
  assert.deepEqual(picker().props.previewSource, { uri: 'file:///other-background.jpg' });
  assert.equal(renderer.root.findByType('CallRingtoneSettings').props.assistantId, 'other-ai');

  await act(async () => { picker().props.onReset(); });
  await act(async () => {
    await alerts.at(-1).buttons.find((button) => button.text === '恢复默认').onPress();
  });
  await tick();
  assert.deepEqual(backgroundWrites.at(-1), { clearedAssistantId: 'other-ai' });
  assert.equal(picker().props.previewSource, null);
  assert.equal(backgrounds.get('ai'), 'file:///cropped-background.jpg', '清除只影响当前角色');

  await act(async () => { renderer.root.findByType('NavigationHeader').props.onGoBack(); });
  assert.equal(backCount, 1);
  await act(async () => { renderer.unmount(); });
  assert.equal(backgroundListeners.size, 0, '页面卸载后释放背景订阅');

  // 通话记录页纯粹展示历史列表，不再挂载截图保存开关或读取截图偏好。
  const snapshotReadsBeforeHistory = snapshotReads.length;
  let openedCallId = null;
  await act(async () => {
    renderer = create(React.createElement(CallHistoryScreen, {
      assistantId: 'ai',
      onBack: () => {},
      onOpenRecord: (callId) => { openedCallId = callId; },
    }));
  });
  await tick();
  assert.equal(renderer.root.findByType('NavigationHeader').props.title, '通话记录');
  assert.equal(snapshotReads.length, snapshotReadsBeforeHistory, '通话记录页不再读取截图开关偏好');
  assert.equal(JSON.stringify(renderer.toJSON()).includes('保存 AI 获取的截图'), false);
  await act(async () => {
    renderer.root.findByProps({ accessibilityLabel: '查看通话 2026-12-21 12:00:00' }).props.onPress();
  });
  assert.equal(openedCallId, 'call-1');
  await act(async () => { renderer.unmount(); });

  // App 路由只解析参数与映射返回，缺少 aiId 时回到会话列表。
  let params = { aiId: 'a/b' };
  const navigations = [];
  const { default: AssistantCallSettingsRoute } = loadTypeScriptModule(
    'src/app/assistants/[aiId]/call-settings.tsx',
    {
      ...reactMocks,
      'expo-router': {
        useLocalSearchParams: () => params,
        useRouter: () => ({ back: () => navigations.push('back') }),
        Redirect: 'Redirect',
      },
      '@features/calls': { CallSettingsScreen: 'CallSettingsScreen' },
    },
  );

  await act(async () => { renderer = create(React.createElement(AssistantCallSettingsRoute)); });
  const screenNode = renderer.root.findByType('CallSettingsScreen');
  assert.equal(screenNode.props.assistantId, 'a/b');
  screenNode.props.onBack();
  assert.equal(navigations.pop(), 'back');

  params = { aiId: ['role-2'] };
  await act(async () => { renderer.update(React.createElement(AssistantCallSettingsRoute)); });
  assert.equal(renderer.root.findByType('CallSettingsScreen').props.assistantId, 'role-2');

  params = {};
  await act(async () => { renderer.update(React.createElement(AssistantCallSettingsRoute)); });
  assert.equal(renderer.root.findByType('Redirect').props.href, '/conversations');

  console.log('通话设置与记录页：截图保存开关迁移、角色隔离、通话背景、通话铃声及路由装配验证通过。');
} finally {
  if (renderer) await act(async () => { renderer.unmount(); });
}
