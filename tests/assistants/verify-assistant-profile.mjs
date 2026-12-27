/** 个人主页、资料列表与逐字段编辑、自动保存、人设生成与路由行为。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { act, create } from 'react-test-renderer';
import ts from 'typescript';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
function load(file, dependencies = {}) {
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', compiled)(name => {
    if (name === 'react/jsx-runtime') return jsxRuntime;
    assert.ok(Object.hasOwn(dependencies, name), `${file} 缺少依赖 ${name}`);
    return dependencies[name];
  }, module, module.exports);
  return module.exports;
}
const editor = load('src/shared/ui/AutoSaveDraftEditor.ts');
const react = { ...React, default: React };
const native = { ActivityIndicator: 'ActivityIndicator', Image: 'Image', ImageBackground: 'ImageBackground', Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', View: 'View',
  TouchableOpacity: 'TouchableOpacity', StyleSheet: { create: styles => styles, absoluteFillObject: {} },
  Keyboard: { dismiss() {} }, AppState: { addEventListener: () => ({ remove() {} }) }, BackHandler: { addEventListener: () => ({ remove() {} }) } };
const autoSave = load('src/shared/ui/useAutoSaveDraft.ts', {
  react, 'react-native': native, 'expo-router': {}, './AutoSaveDraftEditor': editor,
});
const draft = load('src/features/assistants/presentation/profile/assistantProfileDraft.ts');
const parse = (field, value) => draft.parseAssistantProfileFieldDraft(field, { value }, ['value']);
assert.deepEqual(parse('name', '  新名称  ').patch, { name: '新名称' });
assert.ok(parse('name', '   ').errors.value);
assert.ok(parse('name', '名'.repeat(21)).errors.value);
assert.ok(parse('name', '行\n第二行').errors.value);
assert.deepEqual(parse('name', '🐈'.repeat(20)).patch, { name: '🐈'.repeat(20) });
assert.deepEqual(parse('nickname', '  老公  ').patch, { nickname: '老公' });
assert.deepEqual(parse('nickname', '   ').patch, { nickname: null });
assert.ok(parse('nickname', 'a\nb').errors.value);
assert.ok(parse('nickname', '长'.repeat(21)).errors.value);
assert.deepEqual(parse('gender', ' 霸王龙 ').patch, { gender: '霸王龙' });
assert.deepEqual(parse('age', '0').patch, { age: 0 });
assert.deepEqual(parse('age', '3000').patch, { age: 3000 });
assert.deepEqual(parse('age', '   ').patch, { age: null });
for (const value of ['外星人', '-1', '18.5', '18岁', '1e2', '9007199254740992']) {
  assert.ok(parse('age', value).errors.value, `拒绝无效年龄：${value}`);
}
const longOther = '\n第一段完整正文。\n' + '保留换行与正文。'.repeat(2000) + '\n最后一行不能丢。\n';
assert.deepEqual(parse('other', longOther).patch, { systemPrompt: longOther });
assert.equal(parse('other', longOther).accepted.length, 1);
assert.deepEqual(parse('other', '   ').patch, { systemPrompt: '   ' });
assert.deepEqual(parse('signature', '  保持好奇  ').patch, { signature: '保持好奇' });
assert.deepEqual(parse('signature', '   ').patch, { signature: '' });
assert.deepEqual(draft.parseAssistantProfileFieldDraft('gender', { value: '女' }, []), { patch: {}, accepted: [], errors: {} });
assert.ok(draft.isAssistantProfileField('age'));
assert.ok(!draft.isAssistantProfileField('avatar'));
assert.deepEqual(draft.ASSISTANT_PROFILE_FIELDS, ['name', 'nickname', 'gender', 'age', 'other', 'signature']);

// 人设生成：只拼接已填写字段，空项整行省略，不发送本机头像 URI，也不截断“其他”。
const { formatAssistantPersona } = load('src/shared/prompt/assistantPersona.ts');
const persona = formatAssistantPersona({
  name: '公开名称', gender: '女', age: 0, signature: '保持好奇', systemPrompt: longOther, avatar: 'file:///local/avatar.jpg',
});
for (const expected of ['- 名称：公开名称', '- 性别：女', '- 年龄：0', '- 签名：保持好奇', '- 其他：\n' + longOther]) {
  assert.ok(persona.includes(expected), `人设包含完整已填写资料：${expected.slice(0, 20)}`);
}
assert.ok(!persona.includes('file:///local/avatar.jpg'), '本机头像 URI 不进入模型人设');
const emptyPersona = formatAssistantPersona({ name: '公开名称', gender: '  ', age: null, signature: ' \n ', systemPrompt: '  \n ' });
assert.equal(emptyPersona, '【AI 资料】\n- 名称：公开名称');
for (const label of ['性别：', '年龄：', '签名：', '其他：']) assert.ok(!emptyPersona.includes(label), `空项整行省略：${label}`);

const promptBuiltIn = load('src/host/prompt/PromptBuiltInContent.ts');
const factoryModule = load('src/host/prompt/PromptPackBlockFactory.ts', {
  '@shared': { DEFAULT_SELF_NAME: '用户' },
  '@features/memory': { recallPassiveMemory: async () => [] },
  '@features/assistants': {
    agentRegistryService: { getSummary: async () => ({ entries: [], text: '' }) },
    getAssistantNicknamePromptContext: async () => ({ content: '' }),
    getHostAICooldownStatus: async () => ({ appointment: { isInCooldown: false } }),
  },
  '@features/moments': { loadSocialInboxSummary: async () => ({ totalUnreadCount: 0, summary: '' }), formatSocialInboxSummary: () => '' },
  '@shared/prompt': { formatAssistantPersona },
  './PromptBuiltInContent': promptBuiltIn,
});
const factory = new factoryModule.PromptPackBlockFactory();
const personaBlock = factory.createPersonaBlock({
  id: 'ai', name: '公开名称', gender: '女', age: 0, signature: '保持好奇', systemPrompt: longOther,
});
assert.equal(personaBlock.status, 'ready');
assert.equal(personaBlock.truncatable, false, '长人设不做应用侧截断');
assert.ok(personaBlock.content.includes(longOther));
const omittedPersonaBlock = factory.createPersonaBlock({
  id: 'ai', name: '公开名称', gender: '  ', age: null, signature: '', systemPrompt: '   \n',
});
for (const label of ['性别：', '年龄：', '签名：', '其他：']) assert.ok(!omittedPersonaBlock.content.includes(label));

// 真实 Prompt Pack：空项不出现在编译后的稳定前缀。
const tokenEstimator = { ...load('src/shared/prompt/estimateTextTokens.ts'), ...load('src/shared/prompt/messageTimestamp.ts') };
const tokenBudget = load('src/host/prompt/tokenBudget.ts', { '@shared/prompt': tokenEstimator });
const blockMetadata = load('src/host/prompt/compiler/promptBlockMetadata.ts');
const { PromptPackCompiler } = load('src/host/prompt/compiler/PromptPackCompiler.ts', {
  '@shared/prompt': { CHAT_PROMPT_READING_FLOW: load('src/shared/prompt/readingFlow.ts').CHAT_PROMPT_READING_FLOW, ...tokenEstimator },
  '../tokenBudget': tokenBudget, './promptBlockMetadata': blockMetadata,
});
const { getSystemPromptPreset } = load('src/host/prompt/compiler/systemPromptPresets.ts');
const basePreset = getSystemPromptPreset('chat.private_reply');
const personaOnlyPreset = { ...basePreset, items: [{ definitionId: 'persona.assistant', slot: 'persona', sortOrder: 30, enabled: true, required: false, protection: 'editable' }] };
const compiledEmpty = new PromptPackCompiler().compile({
  scenario: 'chat.private_reply', blocks: [omittedPersonaBlock], recentMessages: [], currentInput: null, preset: personaOnlyPreset,
});
assert.equal(compiledEmpty.systemPrompt, omittedPersonaBlock.content, '真实 Prompt Pack 只包含名称，空资料逐行省略');
assert.ok(!/性别：|年龄：|签名：|其他：/.test(compiledEmpty.systemPrompt));
const compiledFull = new PromptPackCompiler().compile({
  scenario: 'chat.private_reply', blocks: [personaBlock], recentMessages: [], currentInput: null, preset: personaOnlyPreset,
});
assert.ok(compiledFull.systemPrompt.includes('性别：女') && compiledFull.systemPrompt.includes('年龄：0') && compiledFull.systemPrompt.includes('签名：保持好奇'));
assert.ok(compiledFull.systemPrompt.includes('保留换行与正文。'.repeat(2000)), '长正文完整进入真实 Prompt Pack');

let profile = { id: 'ai', agentId: 'agent-ai', name: '公开名称', nickname: '我的昵称', avatar: null, avatarMediaAssetId: null,
  profileCoverMediaAssetId: null, gender: '女', age: 0, signature: '保持好奇', systemPrompt: '原始人设\n保留排版' };
const writes = [];
let failSave = false;
let failRead = false;
let holdRead = false;
let resolveReadCallback = null;
const listeners = new Set();
const commands = {
  getAIAssistantById: async () => {
    if (failRead) throw new Error('读取失败');
    return holdRead ? new Promise(resolve => { resolveReadCallback = resolve; }) : profile;
  },
  subscribeAIAssistantUpdated: listener => { listeners.add(listener); return () => listeners.delete(listener); },
  subscribeAssistantLifecycleChanged: () => () => {},
  updateAIAssistantSettings: async (id, patch) => {
    assert.equal(id, 'ai');
    if (failSave) throw new Error('写入失败');
    writes.push(patch);
    profile = { ...profile, ...patch };
    for (const listener of listeners) listener(profile);
    return true;
  },
  updateAIAssistantAvatarFromDraft: async () => profile,
};
const { useAIAssistantProfile } = load('src/features/assistants/presentation/profile/useAIAssistantProfile.ts', {
  react, '../../AIAssistantManagement': commands,
});
let avatarUri = null;
let avatarDraft = null;
const { default: useAvatar } = load('src/features/assistants/presentation/profile/useAssistantProfileAvatar.ts', {
  react, '@shared/ui': { showAppDialog: () => {} },
  '@platform/device/DeviceMediaService': {
    PERSISTENT_IMAGE_CATEGORY: { aiAvatar: 'avatar' },
    usePersistentAvatarDraft: ({ committedUri: committed }) => ({
      avatarUri, isPickingAvatar: false, isCommittingAvatar: false,
      pickAvatar: async () => { avatarUri = 'new.jpg'; avatarDraft = { uri: 'new.jpg' }; return { status: 'selected', uri: avatarUri }; },
      resetAvatar: async () => { avatarUri = null; avatarDraft = null; return true; },
      discardAvatarDraft: async () => { avatarUri = committed; avatarDraft = null; },
      commitAvatar: async (save, project) => { const saved = await save(avatarUri, avatarDraft); avatarUri = project(saved); avatarDraft = null; return saved; },
    }),
  },
  '../../AIAssistantManagement': commands,
});
const sharedUI = Object.fromEntries(['AIAvatar', 'AIInfoCard', 'Button', 'EmptyState', 'InputField', 'KeyboardAvoidingContainer', 'ImageViewerModal'].map(name => [name, name]));
sharedUI.showAppDialog = () => {};
const theme = { colors: { brand: { primary: '#123', onPrimary: '#fff' }, text: { primary: '#111', secondary: '#666', tertiary: '#999' },
  icon: { primary: '#123', secondary: '#999' }, background: { app: '#fff', screen: '#f5f5f7' }, surface: { default: '#fff' },
  border: { light: '#ddd' }, feedback: { error: '#f00' } },
  effects: { glass: { enabled: false } }, spacing: { sm: 4, md: 8, lg: 16, xl: 24, xxl: 32 }, radius: { sm: 4, md: 8, lg: 16 }, shadow: { md: {} } };
const profileLayout = load('src/shared/ui/ProfileDetailsLayout.tsx', {
  react, 'react-native': native,
  '@shared/theme': { ThemedSurface: 'ThemedSurface', useThemedStyles: factory => factory(theme) },
  './AutoSaveErrors': { AutoSaveErrors: 'AutoSaveErrors' },
  './InputField': { default: 'InputField' },
  './KeyboardAvoidingContainer': { default: 'KeyboardAvoidingContainer' },
  './NavigationHeader': { default: 'NavigationHeader' },
});
sharedUI.ProfileDetailsList = profileLayout.ProfileDetailsList;
sharedUI.ProfileFieldEditor = profileLayout.ProfileFieldEditor;
const commonDependencies = {
  react, 'react-native': native, 'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
  '@shared/theme': { ThemedSurface: 'ThemedSurface', useThemedStyles: () => ({}), useTheme: () => theme },
  '@shared/avatar/avatarConstants': { AVATAR_SHAPE: { circle: 'circle' } },
  '@features/media': { MediaAssetImage: 'MediaAssetImage', resolveMediaAsset: async mediaAssetId => ({ localUri: `file://${mediaAssetId}` }) },
  '../../../../../assets/stars.jpg': 7,
  '@shared/ui': sharedUI,
  '@shared/ui/NavigationHeader': { default: 'NavigationHeader' },
  '@shared/ui/AutoSaveErrors': { AutoSaveErrors: 'AutoSaveErrors' },
  '@shared/ui/useAutoSaveDraft': autoSave,
  './AssistantProfile.styles': { createAssistantProfileStyles: () => ({}) },
  './AssistantProfileEntries.styles': { createAssistantProfileEntriesStyles: () => ({}) },
};
const { default: Page } = load('src/features/assistants/presentation/profile/AssistantProfilePage.tsx', {
  ...commonDependencies, './useAIAssistantProfile': { useAIAssistantProfile },
});
const { default: SpaceCover } = load('src/features/assistants/presentation/profile/AssistantSpaceCover.tsx', commonDependencies);
const { default: Entries } = load('src/features/assistants/presentation/profile/AssistantProfileEntries.tsx', {
  react, 'react-native': native, '@shared/theme': { ...commonDependencies['@shared/theme'], useThemedStyles: () => ({}) },
  './AssistantProfileEntries.styles': { createAssistantProfileEntriesStyles: () => ({}) },
});
const { default: Screen } = load('src/features/assistants/presentation/profile/AssistantProfileScreen.tsx', {
  ...commonDependencies, './AssistantProfilePage': { default: Page }, './AssistantProfileEntries': { default: Entries },
  './AssistantSpaceCover': { default: SpaceCover },
  '../../AssistantNickname': { getAssistantDisplayName: value => value.nickname ?? value.name },
  'lucide-react-native': { ChevronRight: 'ChevronRight', Images: 'Images', SquarePen: 'SquarePen' },
});
const { default: EditScreen } = load('src/features/assistants/presentation/profile/AssistantProfileEditScreen.tsx', {
  ...commonDependencies, './AssistantProfilePage': { default: Page }, './useAssistantProfileAvatar': { default: useAvatar },
  './assistantProfileDraft': draft,
});
const { default: FieldScreen } = load('src/features/assistants/presentation/profile/AssistantProfileFieldScreen.tsx', {
  ...commonDependencies, './AssistantProfilePage': { default: Page }, './assistantProfileDraft': draft,
  '../../AIAssistantManagement': commands,
});
const { default: HostContent } = load('src/host/navigation/AssistantProfileRouteContent.tsx', {
  react, 'expo-router': { useRouter: () => router, useNavigation: () => routeNavigation },
  '@react-navigation/native': { usePreventRemove: (enabled, callback) => { removal = { enabled, callback }; } },
  '@features/assistants': { AssistantProfileEditScreen: EditScreen, AssistantProfileFieldScreen: FieldScreen },
});

let params = { aiId: 'ai' };
let removal;
let routeNavigation;
const dispatched = [];
const pushed = [];
const dismissed = [];
let backCount = 0;
const router = { back: () => backCount++, push: target => pushed.push(target), dismissTo: target => dismissed.push(target) };
routeNavigation = { dispatch: action => dispatched.push(action) };
const expo = { useLocalSearchParams: () => params, useNavigation: () => routeNavigation,
  useRouter: () => router, Redirect: 'Redirect', useFocusEffect() {} };
const { default: Route } = load('src/app/assistants/[aiId].tsx', {
  react, 'expo-router': expo, '@features/assistants': { AssistantProfileScreen: Screen },
});
const { default: EditRoute } = load('src/app/assistants/[aiId]/edit.tsx', {
  react, 'expo-router': expo, '@host/navigation/AssistantProfileRouteContent': { default: HostContent },
});
const { default: FieldRoute } = load('src/app/assistants/[aiId]/edit/[field].tsx', {
  react, 'expo-router': expo, '@host/navigation/AssistantProfileRouteContent': { default: HostContent },
  '@features/assistants': { isAssistantProfileField: draft.isAssistantProfileField },
});

let renderer;
const fields = () => renderer.root.findAllByType('InputField');
const rerender = async () => { await act(async () => { renderer.update(React.createElement(Route)); }); };
const readText = node => typeof node === 'string' ? node : node.children?.map(readText).join('') ?? '';
const findRow = label => renderer.root.findAllByType('TouchableOpacity').find(node => node.props.accessibilityLabel === label);
const renderField = async (field, aiId = 'ai') => {
  params = { aiId: ['ai'], field: [field] };
  if (aiId !== 'ai') params = { aiId, field };
  await act(async () => { renderer.update(React.createElement(FieldRoute)); });
};
try {
  await act(async () => { renderer = create(React.createElement(Route)); });
  assert.equal(fields().length, 0, '默认主页只读，不挂载编辑输入');
  assert.equal(renderer.root.findByType('AIAvatar').props.onPress, undefined);
  assert.equal(writes.length, 0, '只读访问不写入资料');
  assert.equal(renderer.root.findByType('Image').props.source, 7, '未设置封面时显示打包的星空图片');
  await act(async () => { profile = { ...profile, profileCoverMediaAssetId: 'own-cover' }; for (const listener of listeners) listener(profile); });
  assert.equal(renderer.root.findByType('MediaAssetImage').props.mediaAssetId, 'own-cover', '工具提交事实刷新已挂载的主页封面');
  assert.equal(renderer.root.findAllByType('Image').length, 0);
  assert.ok(renderer.root.findAllByType('Text').some(node => readText(node) === '我的昵称'), '有专属昵称时头像下方只显示昵称');
  assert.ok(renderer.root.findAllByType('Text').some(node => readText(node) === '保持好奇'), '主页头像下方展示已填写的签名');
  assert.ok(!renderer.root.findAllByType('Text').some(node => readText(node).includes('公开名称（我的昵称）')), '昵称显示不拼接公开名称括号说明');
  await act(async () => { renderer.root.findAllByType('Button').find(node => node.props.title === '发消息').props.onPress(); });
  assert.equal(dismissed.at(-1), '/chat/ai', '发消息回到当前 AI 的聊天页');
  const entryTitles = ['个人', '时刻', '作品库', '最近活动', '思念引擎', '日程安排'];
  const visibleEntryTitles = renderer.root.findAllByType('Text').map(readText).filter(title => entryTitles.includes(title));
  assert.deepEqual(visibleEntryTitles, entryTitles, '主页入口从上到下为个人、时刻、作品库、最近活动、思念引擎、日程安排');
  const pressEntry = async title => {
    await act(async () => { renderer.root.findAllByType('Pressable').find(node => node.props.accessibilityLabel === title).props.onPress(); });
  };
  await pressEntry('个人');
  assert.equal(pushed.at(-1), '/assistants/ai/edit', '个人入口复用既有资料编辑页');
  await pressEntry('时刻');
  assert.equal(pushed.at(-1), '/assistants/ai/moments', '朋友圈打开当前 AI');
  await pressEntry('作品库');
  assert.equal(pushed.at(-1), '/assistants/ai/works', '主页打开当前 AI 的作品库');
  await pressEntry('最近活动');
  assert.equal(pushed.at(-1), '/raven-cat/recent?aiId=ai', '最近活动打开当前 AI');
  await pressEntry('思念引擎');
  assert.equal(pushed.at(-1), '/raven-cat/longing?aiId=ai', '思念引擎打开当前 AI');
  await pressEntry('日程安排');
  assert.equal(pushed.at(-1), '/raven-cat/proactive-life?aiId=ai', '日程安排打开当前 AI 的日历');
  assert.equal(renderer.root.findByType('NavigationHeader').props.title, '我的昵称的主页');
  assert.equal(renderer.root.findByType('NavigationHeader').props.rightButton, undefined);
  await act(async () => { profile = { ...profile, nickname: null }; for (const listener of listeners) listener(profile); });
  assert.equal(renderer.root.findByType('NavigationHeader').props.title, '公开名称的主页', '清空昵称后导航栏显示公开名称');
  assert.ok(renderer.root.findAllByType('Text').some(node => readText(node) === '公开名称'), '清空昵称后头像下方显示公开名称');
  await act(async () => { profile = { ...profile, nickname: '我的昵称', signature: '   ' }; for (const listener of listeners) listener(profile); });
  assert.ok(!renderer.root.findAllByType('Text').some(node => readText(node) === '保持好奇'), '空签名省略，不保留占位');
  await act(async () => { profile = { ...profile, signature: '保持好奇' }; for (const listener of listeners) listener(profile); });
  await pressEntry('个人');
  assert.equal(pushed.at(-1), '/assistants/ai/edit', '个人入口跳转同一 AI 的个人页');

  // 个人页：头像、用户名、专属昵称、性别、年龄、其他、签名逐项编辑。
  await act(async () => { renderer.update(React.createElement(EditRoute)); });
  assert.equal(renderer.root.findByType('NavigationHeader').props.title, '个人');
  const rowLabels = ['修改头像', '修改用户名', '修改专属昵称', '修改性别', '修改年龄', '修改其他', '修改签名'];
  assert.deepEqual(renderer.root.findAllByType('TouchableOpacity').map(node => node.props.accessibilityLabel), rowLabels, '个人页字段顺序为头像、用户名、专属昵称、性别、年龄、其他、签名');
  assert.equal(fields().length, 0, '资料列表只读，编辑在独立字段页');
  assert.equal(findRow('修改年龄').findAllByType('Text')[1].props.children, '0', '年龄 0 显示为已填写');
  await act(async () => { findRow('修改性别').props.onPress(); });
  assert.equal(pushed.at(-1), '/assistants/ai/edit/gender', '点击字段进入该 AI 的字段编辑页');

  params = { aiId: ['ai'], field: ['gender'] };
  await act(async () => { renderer.update(React.createElement(FieldRoute)); });
  assert.equal(renderer.root.findByType('NavigationHeader').props.title, '性别');
  assert.equal(renderer.root.findAllByType('ThemedSurface').length, 0, '单字段编辑页与用户资料页一致，不额外套卡片容器');
  assert.equal(fields()[0].props.value, '女');
  await act(async () => { fields()[0].props.onChangeText('霸王龙'); });
  assert.equal(writes.length, 0, '输入等待失焦或返回');
  assert.equal(removal.enabled, true, '字段草稿使返回进入保存边界');
  await act(async () => { fields()[0].props.onBlur(); });
  assert.deepEqual(writes.at(-1), { gender: '霸王龙' }, '性别自由填写并独立提交');
  await act(async () => { removal.callback({ data: { action: { type: 'POP' } } }); });
  assert.deepEqual(dispatched.at(-1), { type: 'POP' }, '保存后重放原生返回动作');

  profile = { ...profile, age: null };
  await renderField('age');
  assert.equal(fields()[0].props.value, '');
  assert.equal(fields()[0].props.keyboardType, 'number-pad');
  await act(async () => { fields()[0].props.onChangeText('0'); fields()[0].props.onBlur(); });
  assert.deepEqual(writes.at(-1), { age: 0 }, '年龄 0 有效并原样保存');
  assert.equal(profile.age, 0);
  const popCount = dispatched.length;
  await act(async () => { fields()[0].props.onChangeText('18.5'); });
  await act(async () => { removal.callback({ data: { action: { type: 'POP' } } }); });
  assert.equal(dispatched.length, popCount, '无效年龄阻止返回并保留草稿');
  assert.equal(fields()[0].props.value, '18.5');
  assert.ok(fields()[0].props.error);
  await act(async () => { fields()[0].props.onChangeText(''); });
  await act(async () => { fields()[0].props.onBlur(); });
  assert.deepEqual(writes.at(-1), { age: null }, '清空年龄保存为未填写');
  assert.equal(profile.age, null);

  await renderField('name');
  assert.equal(fields()[0].props.value, '公开名称');
  await act(async () => { fields()[0].props.onChangeText('   '); fields()[0].props.onBlur(); });
  assert.ok(fields()[0].props.error, '用户名为空显示校验错误');
  assert.equal(profile.name, '公开名称', '无效用户名不写库');
  await act(async () => { fields()[0].props.onChangeText(' 新名称 '); fields()[0].props.onBlur(); });
  assert.deepEqual(writes.at(-1), { name: '新名称' }, '用户名对应公开名称');

  await renderField('nickname');
  assert.equal(fields()[0].props.value, '我的昵称');
  await act(async () => { fields()[0].props.onChangeText('   '); fields()[0].props.onBlur(); });
  assert.deepEqual(writes.at(-1), { nickname: null }, '清空专属昵称保存为 null');
  await act(async () => { fields()[0].props.onChangeText(' 新昵称 '); fields()[0].props.onBlur(); });
  assert.deepEqual(writes.at(-1), { nickname: '新昵称' });

  await renderField('signature');
  assert.equal(fields()[0].props.value, '保持好奇');
  assert.equal(fields()[0].props.autoGrow, true);
  await act(async () => { fields()[0].props.onChangeText('  保持好奇  '); fields()[0].props.onBlur(); });
  assert.deepEqual(writes.at(-1), { signature: '保持好奇' });
  await act(async () => { fields()[0].props.onChangeText(''); fields()[0].props.onBlur(); });
  assert.deepEqual(writes.at(-1), { signature: '' }, '清空签名');

  profile = { ...profile, systemPrompt: longOther };
  await renderField('other');
  assert.equal(fields()[0].props.value, longOther, '旧 AI 的长人设原样可见');
  assert.equal(fields()[0].props.maxLength, undefined, '其他不限字数');
  assert.equal(fields()[0].props.autoGrow, true);
  const editedOther = '\n新的长人设\n' + '逐行保留。'.repeat(5000) + '\n结束。\n';
  await act(async () => { fields()[0].props.onChangeText(editedOther); });
  await act(async () => { removal.callback({ data: { action: { type: 'POP' } } }); });
  assert.deepEqual(writes.at(-1), { systemPrompt: editedOther }, '其他保留正文与换行且返回前提交');
  assert.equal(profile.systemPrompt, editedOther, '旧 AI 人设继续编辑生效');

  // 保存失败保留草稿，重试成功后提交；无效输入恢复已保存值。
  profile = { ...profile, gender: '女' };
  params = { aiId: ['ai'], field: ['gender'] };
  await act(async () => { renderer.unmount(); });
  await act(async () => { renderer = create(React.createElement(FieldRoute)); });
  failSave = true;
  await act(async () => { fields()[0].props.onChangeText('失败草稿'); fields()[0].props.onBlur(); });
  assert.equal(fields()[0].props.value, '失败草稿');
  const errorNode = renderer.root.findAllByType('AutoSaveErrors').find(node => node.props.error);
  assert.ok(errorNode && errorNode.props.error, '写入失败显示错误');
  failSave = false;
  await act(async () => { errorNode.props.retry(); });
  assert.deepEqual(writes.at(-1), { gender: '失败草稿' }, '重试提交失败草稿');
  assert.equal(profile.gender, '失败草稿');

  profile = { ...profile, gender: '女' };
  await act(async () => { renderer.unmount(); });
  await act(async () => { renderer = create(React.createElement(FieldRoute)); });
  failSave = true;
  await act(async () => { fields()[0].props.onChangeText('待放弃'); fields()[0].props.onBlur(); });
  assert.equal(fields()[0].props.value, '待放弃');
  const restoreNode = renderer.root.findAllByType('AutoSaveErrors').find(node => node.props.error);
  failSave = false;
  await act(async () => { restoreNode.props.restore(); });
  assert.equal(fields()[0].props.value, '女', '恢复使用最后保存值');
  await act(async () => { renderer.unmount(); });

  // 路由参数缺失与非法字段。
  params = { field: 'gender' };
  await act(async () => { renderer = create(React.createElement(FieldRoute)); });
  assert.equal(renderer.root.findByType('Redirect').props.href, '/conversations');
  params = { aiId: 'ai', field: 'avatar' };
  await act(async () => { renderer.update(React.createElement(FieldRoute)); });
  assert.equal(renderer.root.findByType('Redirect').props.href, '/assistants/ai/edit');

  // 资料读取与不存在状态。
  params = {}; await rerender();
  assert.equal(renderer.root.findByType('Redirect').props.href, '/conversations');
  params = { aiId: 'ai' }; failRead = true;
  await act(async () => { renderer.update(React.createElement(Route)); });
  assert.equal(renderer.root.findByType('Button').props.title, '重试');
  failRead = false;
  await act(async () => { renderer.root.findByType('Button').props.onPress(); });
  assert.equal(fields().length, 0);
  await act(async () => { renderer.unmount(); });
  holdRead = true;
  await act(async () => { renderer = create(React.createElement(Route)); });
  const old = { ...profile, name: '旧快照' };
  const resolveRead = resolveReadCallback;
  assert.equal(typeof resolveRead, 'function');
  await act(async () => {
    holdRead = false;
    profile = { ...profile, name: '事件中的新名称' };
    for (const listener of listeners) listener(profile);
    resolveRead(old);
  });
  assert.ok(renderer.root.findAllByType('Text').some(item => readText(item) === '新昵称'), '读取事件优先于旧快照');
  profile = null;
  params = { aiId: 'deleted' };
  await act(async () => { renderer.update(React.createElement(Route)); });
  assert.equal(renderer.root.findByType('EmptyState').props.title, '找不到这个 AI');
  assert.equal(fields().length, 0, '无效助手不能进入资料编辑');
  profile = { id: 'ai', agentId: 'agent-ai', name: '公开名称', nickname: '我的昵称', avatar: null, avatarMediaAssetId: null,
    profileCoverMediaAssetId: null, gender: '女', age: 0, signature: '保持好奇', systemPrompt: '原始人设\n保留排版' };
} finally { if (renderer) await act(async () => { renderer.unmount(); }); }

const { default: MomentsHeader } = load('src/features/moments/presentation/MomentsHeader.tsx', {
  ...commonDependencies,
  '@features/assistants': { AssistantSpaceCover: SpaceCover, DEFAULT_ASSISTANT_SPACE_COVER_SOURCE: 7 },
  '@expo/vector-icons': { Ionicons: 'Icon' },
  './useMomentsCover': { useMomentsCover: () => { throw new Error('AI 朋友圈不能读取用户封面'); } },
});
const { default: MomentsScreen } = load('src/features/moments/presentation/AssistantMomentsScreen.tsx', {
  ...commonDependencies, './MomentsTab': { default: props => React.createElement('MomentsTab', props,
    React.createElement(MomentsHeader, { assistant: props.assistant, onBack: props.onBack })) },
  '@features/assistants': { useAIAssistantProfile, getAssistantDisplayName: value => value.nickname || value.name },
});
const { default: MomentsRoute } = load('src/app/assistants/[aiId]/moments.tsx', {
  react, 'expo-router': expo, '@features/moments': { AssistantMomentsScreen: MomentsScreen },
  '@host': { useRetainedRouteRefreshRevision: () => 2 },
});
profile = { id: 'ai', agentId: 'stable-agent', name: '名称', nickname: '昵称', avatar: 'file:///ai.jpg', profileCoverMediaAssetId: null, gender: '', age: null, signature: '', systemPrompt: '' };
params = { aiId: 'ai' };
await act(async () => { renderer = create(React.createElement(MomentsRoute)); });
assert.deepEqual(renderer.root.findByType('MomentsTab').props.assistant, {
  agentId: 'stable-agent', name: '昵称', avatar: 'file:///ai.jpg', profileCoverMediaAssetId: null,
}, 'AI 朋友圈按稳定 actor 身份查询，头像使用该 AI 的资料');
assert.equal(renderer.root.findByType('MomentsTab').props.refreshRevision, 2);
await act(async () => {
  profile = { ...profile, avatar: 'file:///new-ai.jpg' };
  for (const listener of listeners) listener(profile);
});
assert.equal(renderer.root.findByType('MomentsTab').props.assistant.avatar, 'file:///new-ai.jpg');
// 两处页面挂载后，同一资料提交事实同时切换它们的封面，默认资源也保持一致。
await act(async () => { renderer.update(React.createElement(React.Fragment, null,
  React.createElement(Route), React.createElement(MomentsRoute))); });
assert.deepEqual(renderer.root.findAllByType('Image').map(node => node.props.source), [7, 7]);
await act(async () => {
  profile = { ...profile, profileCoverMediaAssetId: 'shared-space-cover' };
  for (const listener of listeners) listener(profile);
});
assert.deepEqual(renderer.root.findAllByType('MediaAssetImage').map(node => node.props.mediaAssetId), ['shared-space-cover', 'shared-space-cover']);
assert.equal(renderer.root.findAllByType('Image').length, 0);
assert.equal(renderer.root.findAllByType('ImageViewer').length, 0, '封面预览默认关闭，点击才打开');
await act(async () => { renderer.unmount(); });
assert.equal(listeners.size, 0);

const { default: ConversationRoute } = load('src/app/chat/[aiId]/index.tsx', {
  react, 'expo-router': expo, '@features/chat': { ChatConversationRouteScreen: 'ChatConversationRouteScreen' },
});
params = { aiId: 'primary' };
await act(async () => { renderer = create(React.createElement(ConversationRoute)); });
renderer.root.findByType('ChatConversationRouteScreen').props.onOpenAssistantProfile('helper/ai');
assert.equal(pushed.at(-1), '/assistants/helper%2Fai', '消息传来的实际 AI 身份由 App 转成路由');
renderer.root.findByType('ChatConversationRouteScreen').props.onOpenMemory('helper/ai');
assert.deepEqual(pushed.at(-1), { pathname: '/memory', params: { assistantId: 'helper/ai', openPanel: '1' } }, '记忆快捷入口由 App 转成自动打开面板的路由');
await act(async () => { renderer.unmount(); });

const { default: MenuRoute } = load('src/app/chat/[aiId]/menu.tsx', {
  'expo-router': expo, '@features/chat': { ChatMenuRouteScreen: 'ChatMenuRouteScreen' },
});
await act(async () => { renderer = create(React.createElement(MenuRoute)); });
renderer.root.findByType('ChatMenuRouteScreen').props.onOpenAssistantProfile();
assert.equal(pushed.at(-1), '/assistants/primary', '更多提供当前 AI 的主页入口');
renderer.root.findByType('ChatMenuRouteScreen').props.onOpenModelSettings();
assert.equal(pushed.at(-1), '/assistants/primary/model-settings', '旧快捷入口直接进入正式设置地址');
renderer.root.findByType('ChatMenuRouteScreen').props.onOpenConversationSettings();
assert.equal(pushed.at(-1), '/assistants/primary/chat-settings');
renderer.root.findByType('ChatMenuRouteScreen').props.onOpenContextSettings();
assert.equal(pushed.at(-1), '/assistants/primary/context-settings');
renderer.root.findByType('ChatMenuRouteScreen').props.onOpenSummary();
assert.equal(pushed.at(-1), '/chat/primary/summary', '更多与主页使用相同摘要地址');
renderer.root.findByType('ChatMenuRouteScreen').props.onOpenCodeLibrary();
assert.equal(pushed.at(-1), '/assistants/primary/works', '聊天更多按当前 AI 打开共用作品库路由');
await act(async () => { renderer.unmount(); });

const { Avatar } = load('src/features/chat/presentation/messages/MessageBubble/Avatar.tsx', {
  react, 'react-native': native, '@shared/ui/AvatarImage': { default: 'AvatarImage' },
  '@shared/avatar/avatarConstants': { AVATAR_SHAPE: { square: 'square' } },
  '@shared/avatar/resolveAvatarSource': { resolveAIAvatarSource: () => ({}), resolveUserAvatarSource: () => ({}) },
  '@shared/theme': { useThemedStyles: () => ({}) }, './styles': { createMessageBubbleStyles: () => ({}) },
});
let avatarClicks = 0;
await act(async () => { renderer = create(React.createElement(Avatar, { isUser: false, aiName: 'AI', onPress: () => avatarClicks++ })); });
renderer.root.findByType('Pressable').props.onPress();
assert.equal(avatarClicks, 1);
await act(async () => { renderer.update(React.createElement(Avatar, { isUser: true, userName: '用户' })); });
assert.equal(renderer.root.findAllByType('Pressable').length, 0, '用户头像保持纯展示');
await act(async () => { renderer.unmount(); });

const { default: GroupRoute } = load('src/app/chat/groups/[groupId].tsx', {
  react, 'expo-router': expo, '@features/chat': { GroupConversationRouteScreen: 'GroupConversationRouteScreen' },
});
params = { groupId: 'group-a' };
await act(async () => { renderer = create(React.createElement(GroupRoute)); });
for (const assistantId of ['member-a', 'member/b']) {
  renderer.root.findByType('GroupConversationRouteScreen').props.onOpenAssistantProfile(assistantId);
  assert.equal(pushed.at(-1), `/assistants/${encodeURIComponent(assistantId)}`, '群聊按所点成员进入主页');
}
await act(async () => { renderer.unmount(); });

const navigation = load('src/features/moments/presentation/MomentNavigation.tsx', { react });
const { default: MomentBoundary } = load('src/host/navigation/MomentSharingBoundary.tsx', {
  react, 'expo-router': expo,
  '@features/moments': navigation,
  '@features/chat': {
    ChatShareNavigationProvider: ({ children }) => children,
    ChatContentShareSheet: () => null,
    useChatContentShare: () => ({ open: async () => {} }),
  },
});
const { default: MomentItem } = load('src/features/moments/presentation/MomentItem.tsx', {
  ...commonDependencies,
  'react-native': { ...native, TouchableOpacity: 'TouchableOpacity' },
  'lucide-react-native': { MapPin: 'MapPin', Share2: 'Share2' },
  './MomentNavigation': navigation,
  '@features/profile': { SELF_USER_PROFILE_ID: 'self' },
  '@features/media': { MediaAssetImage: 'MediaAssetImage' },
  './momentItem/formatters': { formatTime: value => value, getLikesText: () => '' },
  './momentItem/icons': { Avatar: 'Avatar', CommentIcon: 'CommentIcon', HeartIcon: 'HeartIcon', MoreIcon: 'MoreIcon' },
  './momentItem/modals': { AIManagerModal: () => null, CommentInputModal: () => null, MoreMenuModal: () => null },
  './momentItem/styles': { createMomentItemStyles: () => ({}) },
  './momentItem/permissions': load('src/features/moments/presentation/momentItem/permissions.ts'),
  './momentActionFeedback': {}, './MomentAudienceDraft': { describeMomentVisibility: () => null },
  './MomentMediaViewerModal': { default: () => null },
});
const moment = { id: 'moment-a', actorType: 'ai', actorId: 'agent-a', assistantId: 'ai/a',
  userName: '同名 AI', avatar: null, content: '时刻正文', createdAt: null, audienceMode: 'all', media: [], comments: [], likes: [] };
const renderMoment = item => React.createElement(MomentBoundary, null, React.createElement(MomentItem, { item }));
await act(async () => { renderer = create(renderMoment(moment)); });
const avatarButton = () => renderer.root.findByType('Avatar').parent;
assert.equal(avatarButton().type, 'TouchableOpacity');
avatarButton().props.onPress();
assert.equal(pushed.at(-1), '/assistants/ai%2Fa', '朋友圈头像通过 Host 进入对应主页');
const authorName = renderer.root.findAllByType('Text').find(node => readText(node) === '同名 AI');
assert.equal(authorName.props.onPress, undefined);
assert.equal(authorName.parent.type, 'View', '名称不在头像点击区域中');
renderer.root.findAllByType('Text').find(node => readText(node) === '时刻正文').parent.props.onPress();
assert.equal(pushed.at(-1), '/moments/moment-a', '正文仍打开原帖');
await act(async () => { renderer.update(renderMoment({ ...moment, actorId: 'agent-b', assistantId: 'ai-b' })); });
avatarButton().props.onPress();
assert.equal(pushed.at(-1), '/assistants/ai-b', '同名 AI 按身份分别打开主页');
for (const item of [{ ...moment, assistantId: null }, { ...moment, actorType: 'user', actorId: 'self', assistantId: null }]) {
  await act(async () => { renderer.update(renderMoment(item)); });
  assert.equal(avatarButton().type, 'View', '已删除 AI 与用户头像没有主页入口');
}
await act(async () => { renderer.unmount(); });
console.log('AI 个人主页：展示、编辑、资料同步、系统返回、单聊／群聊及朋友圈头像路由验证通过。');
