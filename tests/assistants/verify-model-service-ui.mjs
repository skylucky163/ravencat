/** 多 Key 的真实 React 表单、分组选择与迟到模型列表回归，不冻结源码形状。 */
import { repoRoot as root } from '../helpers/repo-root.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import ts from 'typescript';
const require = createRequire(import.meta.url), React = require('react'), renderer = require('react-test-renderer');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function load(file, dependencies = {}, cache = new Map()) {
  const absolute = path.resolve(root, file);
  if (cache.has(absolute)) return cache.get(absolute);
  const compiled = ts.transpileModule(fs.readFileSync(absolute, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText;
  const module = { exports: {} }; cache.set(absolute, module.exports);
  new Function('require', 'module', 'exports', compiled)(name => {
    if (name === 'react' || name === 'react/jsx-runtime') return require(name);
    if (Object.hasOwn(dependencies, name)) return dependencies[name];
    const target = name.startsWith('.') ? path.resolve(path.dirname(absolute), name)
      : name.startsWith('@shared/') ? path.join(root, 'src/shared', name.slice(8)) : null;
    const source = target && ['.ts','.tsx'].map(suffix => target + suffix).find(candidate => fs.existsSync(candidate));
    if (source) return load(source, dependencies, cache);
    throw new Error(`${file} 缺少依赖 ${name}`);
  }, module, module.exports);
  cache.set(absolute, module.exports); return module.exports;
}
const native = { View: 'View', Text: 'Text', ScrollView: 'ScrollView', ActivityIndicator: 'Spinner', Pressable: 'Pressable',
  StyleSheet: { create: styles => styles, hairlineWidth: 1 },
  AppState: { addEventListener: () => ({ remove() {} }) }, BackHandler: { addEventListener: () => ({ remove() {} }) } };
const pickerNative = { ...native, FlatList: ({ data, renderItem, ListEmptyComponent }) => React.createElement('Connections', null,
  data.length ? data.map(item => React.createElement('ConnectionGroup', { key: item.id }, renderItem({ item }))) : ListEmptyComponent) };
const pickerIcons = { Check: 'Check', ChevronDown: 'ChevronDown', ChevronRight: 'ChevronRight', Plus: 'Plus' };
const theme = load('src/shared/theme/themes/defaultLight.ts').defaultLightTheme;
const dialogs = [];
const shared = Object.fromEntries(['Button','DropdownField','InputField','KeyboardAvoidingContainer','NavigationHeader'].map(name => [name,name]));
shared.showAppDialog = options => dialogs.push(options);
shared.NavigationHeader = function NavigationHeader({ rightButton, ...props }) { return React.createElement('NavigationHeader', props, rightButton); };
const dependencies = {
  'react-native': native, 'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' }, '@shared/ui': shared,
  '@shared/theme': { ThemedSurface: 'Surface', useTheme: () => theme }, '@shared/ui/AutoSaveErrors': { AutoSaveErrors: 'AutoSaveErrors' },
  '@shared/ui/useAutoSaveFeedback': { useAutoSaveFeedback: () => ({ scrollRef: null, blocked: false, setBlocked() {}, revealErrors() {} }) },
  '../../ModelServiceErrors': { modelServiceFailureMessage: () => '本次操作失败，输入已保留。' },
};
dependencies['@shared/ui/useAutoSaveDraft'] = load('src/shared/ui/useAutoSaveDraft.ts', { 'react-native': native, 'expo-router': { useFocusEffect: React.useEffect } });
const formPath = 'src/features/assistants/presentation/auxiliaryModels/ModelServiceEditScreen.tsx';
const act = renderer.act;
const fields = screen => screen.root.findAllByType('InputField');
const button = (screen, title) => screen.root.findAllByType('Button').find(node => node.props.title === title);
for (const themeFile of ['defaultLight', 'defaultDark', 'liquidGlass', 'moonKimi', 'paperNote']) {
  const formTheme = Object.values(load(`src/shared/theme/themes/${themeFile}.ts`))[0];
  const { ThemedSurface } = load('src/shared/theme/components/ThemedSurface.tsx', {
    'react-native': native,
    '../useTheme': { useTheme: () => formTheme },
    './GlassSurface': { GlassSurface: 'GlassMaterial' },
  });
  const Form = load(formPath, { ...dependencies,
    '@shared/theme': { useTheme: () => formTheme, ThemedSurface },
    '../../ModelServices': { createModelServiceGroupConfig: async () => ({ refreshWarning: null }) },
  }).default;
  let screen;
  await act(async () => { screen = renderer.create(React.createElement(Form, { onBack() {} })); });
  assert.notEqual(formTheme.colors.surface.input, formTheme.colors.surface.default, `${themeFile} 的输入与内容面使用不同底色`);
  assert.equal(screen.root.findAllByType('GlassMaterial').length, formTheme.effects.glass.enabled ? 1 : 0);
  await act(async () => button(screen, '＋ 添加 API Key').props.onPress());
  assert.equal(screen.root.findAllByType('GlassMaterial').length, formTheme.effects.glass.enabled ? 1 : 0, '增加 Key 仍由整张表单拥有唯一玻璃材质');
  await act(async () => screen.unmount());
}
{
  const created = []; let screen;
  const Form = load(formPath, { ...dependencies, '../../ModelServices': { createModelServiceGroupConfig: async input => { created.push(input); return { refreshWarning: null }; } } }).default;
  await act(async () => { screen = renderer.create(React.createElement(Form, { onBack() {} })); });
  assert.deepEqual(fields(screen).map(field => field.props.label), ['配置名称','Base URL','Key 名称（选填）','API Key']);
  await act(async () => button(screen, '创建').props.onPress()); assert.equal(created.length, 0);
  await act(async () => button(screen, '＋ 添加 API Key').props.onPress());
  await act(async () => button(screen, '＋ 添加 API Key').props.onPress());
  assert.deepEqual(fields(screen).filter(field => field.props.label === 'Key 名称（选填）').map(field => field.props.placeholder), ['1','2','3']);
  await act(async () => screen.root.findAllByType('Button').filter(node => node.props.title === '移除此 Key')[1].props.onPress());
  assert.deepEqual(fields(screen).filter(field => field.props.label === 'Key 名称（选填）').map(field => field.props.placeholder), ['1','3']);
  for (const [label,value] of [['配置名称','中转站'],['Base URL','https://relay.invalid/v1']]) {
    await act(async () => fields(screen).find(field => field.props.label === label).props.onChangeText(value));
  }
  await act(async () => fields(screen).filter(field => field.props.label === 'API Key')[0].props.onChangeText(' key-a '));
  await act(async () => fields(screen).filter(field => field.props.label === 'API Key')[1].props.onChangeText('key-c'));
  await act(async () => button(screen, '创建').props.onPress());
  assert.equal(created.length, 1); assert.deepEqual(created[0].keys.map(key => [key.name,key.ordinal,key.apiKey]), [['',1,'key-a'],['',3,'key-c']]);
  await act(async () => screen.unmount());
}
const keyA = { id: 'key-a', groupId: 'group', name: '中转站', keyName: '语音', ordinal: 1, baseUrl: 'https://relay.invalid/v1', apiKey: 'private-a', authType: 'apiKey', credentialsJson: '{}' };
const keyB = { ...keyA, id: 'key-b', keyName: '识图', ordinal: 2, apiKey: 'private-b' };
const group = { id: 'group', name: '中转站', baseUrl: keyA.baseUrl, authType: 'apiKey', keys: [keyA,keyB], nextKeyOrdinal: 3 };
{
  const writes = [], deleted = []; let screen, releaseCreate;
  const commands = {
    getModelServiceGroupConfig: async () => group,
    updateModelServiceGroupConfig: async () => ({ group, refreshWarning: null }),
    saveModelServiceKeyConfig: async (groupId, id, patch) => {
      writes.push({ groupId,id,patch });
      if (!id) await new Promise(resolve => { releaseCreate = resolve; });
      return { config: { ...(id === keyB.id ? keyB : keyA), id: id ?? 'new-key', ...patch }, refreshWarning: null };
    },
    deleteModelServiceKeyConfig: async id => { deleted.push(id); return { refreshWarning: null }; },
  };
  const Form = load(formPath, { ...dependencies, '../../ModelServices': commands }).default;
  await act(async () => { screen = renderer.create(React.createElement(Form, { serviceId: group.id, onBack() {} })); });
  await act(async () => fields(screen).filter(field => field.props.label === 'Key 名称（选填）')[0].props.onChangeText('聊天'));
  await act(async () => fields(screen).filter(field => field.props.label === 'Key 名称（选填）')[0].props.onBlur());
  assert.deepEqual(writes, [{ groupId: group.id, id: keyA.id, patch: { name: '聊天' } }]);
  assert.equal(fields(screen).filter(field => field.props.label === 'API Key')[1].props.value, 'private-b');
  await act(async () => button(screen, '＋ 添加 API Key').props.onPress());
  await act(async () => fields(screen).filter(field => field.props.label === 'API Key')[2].props.onChangeText('new-private-key'));
  await act(async () => { fields(screen).filter(field => field.props.label === 'API Key')[2].props.onBlur(); });
  assert.ok(releaseCreate);
  let removing;
  await act(async () => { removing = screen.root.findAllByType('Button').filter(node => node.props.title === '移除此 Key')[2].props.onPress(); });
  assert.deepEqual(deleted, [], '删除新槽位必须等待已提交的创建结果');
  await act(async () => { releaseCreate(); await removing; });
  assert.deepEqual(deleted, ['new-key'], '移除正在创建的 Key 不能留下隐形连接');
  assert.equal(fields(screen).filter(field => field.props.label === 'API Key').length, 2);
  await act(async () => button(screen, '移除此 Key').props.onPress());
  await act(async () => dialogs.at(-1).buttons.find(item => item.style === 'destructive').onPress());
  assert.deepEqual(deleted, ['new-key',keyA.id]);
  assert.equal(fields(screen).find(field => field.props.label === 'API Key').props.value, keyB.apiKey);
  await act(async () => screen.unmount());
}
{
  const picked = [];
  const backup = { ...group, id: 'backup', name: '备用连接', baseUrl: 'https://backup.invalid/v1', keys: [{ ...keyA, id: 'backup-key', name: '备用连接' }] };
  const Picker = load('src/features/assistants/presentation/auxiliaryModels/ServiceConnectionPicker.tsx', {
    ...dependencies, 'lucide-react-native': pickerIcons,
    '../../AuxiliaryModelsChanged': { subscribeAuxiliaryModelsChanged: () => () => {} },
    '@shared/ui': { ...shared, ModalSheet: ({ visible, title, children }) => visible ? React.createElement('Sheet', { title }, children) : null },
    'react-native': pickerNative,
    '../../ModelServices': { listModelServiceGroupConfigs: async () => [group,backup], getModelServiceConfig: async id => ({ ...(id === keyA.id ? keyA : keyB), apiKey: 'fresh-private-key' }) },
  }).default;
  function Host() {
    const [selected, select] = React.useState(keyA.id);
    return React.createElement(Picker, { baseUrl: keyA.baseUrl, apiKey: keyA.apiKey, serviceConfigId: selected,
      onFill: key => { picked.push(key); select(key.id); } });
  }
  let screen; await act(async () => { screen = renderer.create(React.createElement(Host)); });
  await act(async () => button(screen, '中转站 · 语音').props.onPress());
  assert.equal(screen.root.findByType('Sheet').props.title, '选择模型连接');
  const searchInput = () => screen.root.findByType('Sheet').findByType('InputField');
  const groupButtons = () => screen.root.findAllByType('Pressable').filter(node => node.props.accessibilityState?.expanded !== undefined);
  const keyRows = () => screen.root.findAllByType('Pressable').filter(node => node.props.accessibilityRole === 'radio');
  assert.equal(searchInput().props.value, '');
  assert.deepEqual(groupButtons().map(node => node.props.accessibilityState.expanded), [false,false], '已有连接入口统一默认收起所有分组');
  assert.equal(keyRows().length, 0);
  await act(async () => searchInput().props.onChangeText('备用'));
  assert.deepEqual(groupButtons().map(node => node.props.accessibilityLabel), [`备用连接，${backup.baseUrl}`], '按服务名称关键词筛选分组');
  await act(async () => searchInput().props.onChangeText('不存在的服务'));
  assert.equal(groupButtons().length, 0);
  assert.ok(screen.root.findAllByType('Text').some(node => String(node.props.children).includes('没有匹配的服务')));
  await act(async () => searchInput().props.onChangeText('  RELAY.INVALID  '));
  assert.deepEqual(groupButtons().map(node => node.props.accessibilityLabel), [`中转站，${group.baseUrl}`], '按 Base URL 关键词忽略大小写和首尾空白筛选分组');
  await act(async () => searchInput().props.onChangeText(''));
  assert.equal(groupButtons().length, 2);
  await act(async () => groupButtons()[0].props.onPress());
  const text = screen.root.findAllByType('Text').map(node => node.props.children).join(' ');
  assert.ok(text.includes('中转站') && text.includes(keyA.baseUrl) && text.includes('识图'));
  assert.ok(text.includes(keyA.apiKey) && text.includes(keyB.apiKey), '展开后显示 Key 名称和完整凭据');
  await act(async () => groupButtons()[1].props.onPress());
  assert.equal(keyRows().length, 3); assert.equal(picked.length, 0, '展开分组不选择连接');
  await act(async () => groupButtons()[1].props.onPress());
  assert.equal(keyRows().length, 2, '收起分组隐藏它的 Key');
  await act(async () => searchInput().props.onChangeText('relay.invalid'));
  const options = keyRows();
  assert.equal(options[0].props.accessibilityState.checked, true);
  await act(async () => options[1].props.onPress());
  assert.equal(picked[0].id, keyB.id); assert.equal(picked[0].apiKey, 'fresh-private-key', '选择时读取该 Key 的当前连接');
  assert.ok(button(screen, '中转站 · 识图'));
  await act(async () => button(screen, '中转站 · 识图').props.onPress());
  assert.equal(searchInput().props.value, '', '再次打开弹窗时清空上次搜索词');
  assert.equal(groupButtons().length, 2);
  await act(async () => screen.unmount());
}
{
  const keyC = { ...keyA, id: 'key-c', groupId: 'second', name: '另一组配置', keyName: '备用', apiKey: 'private-c', baseUrl: ` ${keyA.baseUrl}/// ` };
  const second = { ...group, id: keyC.groupId, name: keyC.name, baseUrl: keyC.baseUrl, keys: [keyC] };
  const otherGroups = [
    { ...group, id: 'other-host', baseUrl: 'https://other.invalid/v1' },
    { ...group, id: 'other-path', baseUrl: 'https://relay.invalid/v2' },
    { ...group, id: 'other-protocol', baseUrl: 'http://relay.invalid/v1' },
    { ...group, id: 'signed', authType: 'tencentCloud' },
    { ...group, id: 'empty', keys: [] },
  ];
  const picked = []; let screen, addressChanged = false, reads = 0;
  const Picker = load('src/features/assistants/presentation/auxiliaryModels/ServiceConnectionPicker.tsx', {
    ...dependencies, 'lucide-react-native': pickerIcons,
    '../../AuxiliaryModelsChanged': { subscribeAuxiliaryModelsChanged: () => () => {} },
    '@shared/ui': { ...shared, ModalSheet: ({ visible, title, children }) => visible ? React.createElement('Sheet', { title }, children) : null },
    'react-native': pickerNative,
    '../../ModelServices': {
      listModelServiceGroupConfigs: async () => { reads++; return [group, second, ...otherGroups]; },
      getModelServiceConfig: async id => ({ ...[keyA,keyB,keyC].find(key => key.id === id), ...(addressChanged ? { baseUrl: 'https://other.invalid/v1' } : {}) }),
    },
  }).default;
  const InputField = load('src/shared/ui/InputField.tsx', {
    'react-native': { ...native, TextInput: 'TextInput', StyleSheet: { create: styles => styles } },
    '@shared/theme': { useTheme: () => theme, useThemedStyles: create => create(theme) },
  }).default;
  function Host({ baseUrl = keyA.baseUrl }) {
    const [apiKey, setApiKey] = React.useState(keyB.apiKey);
    return React.createElement(InputField, { label: 'API Key', value: apiKey, autoGrow: true, onChangeText: setApiKey,
      rightAccessory: React.createElement(Picker, { mode: 'key', baseUrl, apiKey,
        onFill: key => { picked.push(key); setApiKey(key.apiKey); } }) });
  }
  const plus = () => screen.root.findAllByType('Pressable').find(node => node.props.accessibilityLabel === '从相同地址填入 Key');
  const groupButtons = () => screen.root.findAllByType('Pressable').filter(node => node.props.accessibilityState?.expanded !== undefined);
  const rows = () => screen.root.findAllByType('Pressable').filter(node => node.props.accessibilityRole === 'radio');
  await act(async () => { screen = renderer.create(React.createElement(Host)); });
  assert.ok(screen.root.findByType('TextInput')); assert.ok(screen.root.findByType('Plus'));
  await act(async () => plus().props.onPress());
  assert.equal(screen.root.findByType('Sheet').props.title, '选择模型连接');
  assert.equal(screen.root.findAllByType('ConnectionGroup').length, 2, '同地址不同名称的配置都可选择');
  assert.equal(rows().length, 0, '快捷填 Key 入口统一默认收起所有分组');
  await act(async () => groupButtons()[0].props.onPress());
  await act(async () => groupButtons()[1].props.onPress());
  assert.equal(rows().length, 3, '列出匹配分组的全部 Key，过滤不同地址、认证方式和空分组');
  assert.deepEqual(rows().map(row => row.props.accessibilityState.checked), [false,true,false]);
  const visibleText = screen.root.findAllByType('Text').map(node => node.props.children).join(' ');
  assert.ok(visibleText.includes('另一组配置') && visibleText.includes(keyC.apiKey));
  await act(async () => rows()[2].props.onPress());
  assert.equal(picked[0].id, keyC.id); assert.equal(screen.root.findByType('TextInput').props.value, keyC.apiKey);
  assert.equal(screen.root.findAllByType('Sheet').length, 0);
  await act(async () => plus().props.onPress());
  assert.deepEqual(groupButtons().map(node => node.props.accessibilityState.expanded), [false,false], '再次打开仍然统一收起，不沿用上次的展开状态');
  await act(async () => groupButtons()[1].props.onPress());
  addressChanged = true;
  await act(async () => rows()[0].props.onPress());
  assert.equal(picked.length, 1, '列表打开后源地址改变，不能将凭据填入旧地址');
  assert.ok(button(screen, '重新读取'));
  await act(async () => button(screen, '重新读取').props.onPress());
  assert.equal(reads, 3);
  await act(async () => { screen.update(React.createElement(Host, { baseUrl: 'https://no-match.invalid/v1' })); });
  await act(async () => plus().props.onPress());
  assert.equal(rows().length, 0);
  assert.ok(screen.root.findAllByType('Text').some(node => String(node.props.children).includes('没有相同地址')));
  await act(async () => { screen.update(React.createElement(Host, { baseUrl: '' })); });
  assert.equal(plus().props.disabled, true, '未确定地址时不能填充 Key');
  await act(async () => screen.unmount());
}
{
  const speechQueries = [];
  const speech = {
    ...load('src/features/speech/application/SpeechProviderCatalog.ts'),
    listSpeechProviderOptions: async configuration => {
      speechQueries.push(configuration);
      if (speechQueries.length > 1) throw new Error('模型目录不可用');
      return { models: [{ value: 'listed-tts', label: '目录模型' }], voices: [] };
    },
    SpeechConfigurationTest: 'SpeechConfigurationTest',
  };
  const Form = load('src/features/assistants/presentation/auxiliaryModels/SpeechModelEditScreen.tsx', {
    ...dependencies, '@features/speech': speech, './ServiceConnectionPicker': 'ServiceConnectionPicker',
    'react-native': { ...native, TouchableOpacity: 'TouchableOpacity', Keyboard: { dismiss() {} } },
    '@shared/ui': { ...shared, ToggleField: 'ToggleField', ModelPickerField: 'ModelPickerField', ModelPickerModal: 'ModelPickerModal' },
    '@shared/ui/NavigationHeader': shared.NavigationHeader,
    '@shared/ui/useAutoSaveFeedback': { useAutoSaveFeedback: () => ({ scrollRef: null, blocked: false, setBlocked() {}, revealErrors() {}, fieldLayout: () => () => {} }) },
  }).default;
  const props = { initialData: null, saving: false, async onSave() {}, async onCreate() {}, onBack() {} };
  let screen;
  const input = label => fields(screen).find(node => node.props.label === label);
  const dropdown = label => screen.root.findAllByType('DropdownField').find(node => node.props.label === label);
  const model = () => screen.root.findByType('ModelPickerField');
  const picker = () => screen.root.findByType('ModelPickerModal');
  const getTestConfig = () => screen.root.findByType('SpeechConfigurationTest').props.getConfiguration();
  await act(async () => { screen = renderer.create(React.createElement(Form, { ...props, kind: 'tts' })); });
  assert.equal(input('API 地址').props.editable, false, '官方地址展示为只读字段');
  assert.equal(input('API 地址').props.value, 'https://api.minimax.cn/v1');
  await act(async () => dropdown('服务站点').props.onChange('international'));
  assert.equal(input('API 地址').props.value, 'https://api.minimax.io/v1', '地址随站点切换更新');
  assert.equal(input('API Key').props.rightAccessory.props.baseUrl, input('API 地址').props.value, 'TTS 展示地址与快捷填 Key 使用同一连接');
  await act(async () => dropdown('提供方').props.onChange('openaiCompatible'));
  assert.equal(input('API 地址').props.editable, true, '自定义兼容服务仍允许编辑地址');
  await act(async () => input('API 地址').props.onChangeText('https://custom.invalid/v1'));
  assert.equal(input('API 地址').props.value, 'https://custom.invalid/v1');
  assert.equal(screen.root.findAllByType('ServiceConnectionPicker').length, 1, '自定义兼容 TTS 保留已有服务入口');
  await act(async () => { input('API Key').props.onChangeText('tts-key'); model().props.onChangeText('manual-tts'); });
  await act(async () => model().props.onPress());
  assert.equal(speechQueries[0].baseURL, 'https://custom.invalid/v1');
  assert.deepEqual(picker().props.models, [{ id: 'listed-tts', name: '目录模型' }]);
  assert.equal(model().props.value, 'manual-tts');
  await act(async () => picker().props.onSelect('listed-tts'));
  assert.equal(model().props.value, 'listed-tts');
  await act(async () => { model().props.onPress(); await picker().props.onRefresh(); });
  assert.equal(picker().props.error, '模型目录不可用');
  await act(async () => { picker().props.onClose(); model().props.onChangeText(' manual-tts '); });
  await act(async () => assert.equal(getTestConfig().model, 'manual-tts', '模型未出现在目录也可用草稿直接试听'));
  await act(async () => screen.unmount());
  await act(async () => { screen = renderer.create(React.createElement(Form, { ...props, kind: 'stt' })); });
  assert.equal(input('API 地址').props.editable, false);
  assert.equal(input('API 地址').props.value, '', '业务空间未填时不展示不完整的地址');
  assert.equal(input('API Key').props.rightAccessory, undefined, 'ASR 不提供通用 Key 快捷填充');
  await act(async () => input('业务空间 ID').props.onChangeText('workspace-a'));
  assert.equal(input('API 地址').props.value, 'wss://workspace-a.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference');
  await act(async () => dropdown('地域').props.onChange('singapore'));
  assert.equal(input('API 地址').props.value, 'wss://workspace-a.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/inference');
  await act(async () => { input('API Key').props.onChangeText('asr-key'); model().props.onChangeText(' manual-realtime '); });
  await act(async () => assert.equal(getTestConfig().model, 'manual-realtime', '实时识别使用手填的草稿模型'));
  await act(async () => dropdown('提供方').props.onChange('volcengineRealtimeAsr'));
  assert.equal(input('API 地址').props.value, 'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async');
  assert.equal(input('语音服务 API Key').props.placeholder, '填写语音控制台的 API Key');
  assert.equal(input('语音服务 API Key').props.rightAccessory, undefined);
  assert.equal(model().props.onChangeText, undefined, '火山资源规格使用固定选项');
  await act(async () => screen.unmount());
}
{
  let selection, resolveA, resolveB;
  const requests = [];
  const useSelection = load('src/features/assistants/presentation/management/AIModelSettings/useModelSelection.ts', {
    '../../../application/AIModelService': { fetchModelsWithConfig: input => {
      requests.push(input);
      return new Promise(resolve => { if (input.apiKey === 'a') resolveA = resolve; else resolveB = resolve; });
    } },
  }).default;
  function Host({ apiKey }) { selection = useSelection({ apiBaseUrl: keyA.baseUrl, apiKey, selectedModel: '', setSelectedModel() {}, resetKey: 'same-role' }); return null; }
  let screen, pendingA, pendingB;
  await act(async () => { screen = renderer.create(React.createElement(Host, { apiKey: 'a' })); });
  await act(async () => { pendingA = selection.handleFetchModels(); });
  await act(async () => { screen.update(React.createElement(Host, { apiKey: 'b' })); });
  await act(async () => { pendingB = selection.handleFetchModels(); });
  await act(async () => { resolveB({ models: [{ id: 'b-model' }], errorInfo: null }); await pendingB; });
  await act(async () => { resolveA({ models: [{ id: 'a-model' }], errorInfo: null }); await pendingA; });
  assert.deepEqual(selection.availableModels, [{ id: 'b-model' }]); assert.deepEqual(requests.map(request => request.apiKey), ['a','b']);
  await act(async () => screen.unmount());
}
{
  const changes = [];
  let policy, screen;
  const usePolicy = load('src/features/assistants/presentation/management/AIModelSettings/useThinkingPolicy.ts', {
    '../../../AIAssistantManagement': { updateAssistantThinkingPolicy: async (id, target, change) => changes.push({ id, target, change }) },
    '../../../ModelServices': { getServiceThinkingPolicy: async (_url, key) => key === keyB.apiKey ? { format: 'none' } : undefined },
  }).default;
  const target = { serviceConfigId: keyA.id, model: 'shared', apiBaseUrl: keyA.baseUrl, apiKey: keyA.apiKey };
  function PolicyHost({ saved, declared, keyDraft }) {
    policy = usePolicy({ aiAssistant: { id: 'role', ...target, thinkingPolicy: { supportedParameters: saved } },
      form: { ...target, selectedModel: target.model, apiKey: keyDraft ?? keyA.apiKey },
      selection: { selectedInfo: { supportedParameters: declared } } });
    return null;
  }
  const old = ['thinking'];
  await act(async () => { screen = renderer.create(React.createElement(PolicyHost, { saved: old, declared: old })); });
  const next = ['enable_thinking'];
  await act(async () => screen.update(React.createElement(PolicyHost, { saved: next, declared: old })));
  assert.equal(changes.length, 0, '其他页面刷新后，当前页面不能用旧列表写回');
  assert.deepEqual(policy.thinkingPolicy.supportedParameters, next);
  const refresh = [];
  await act(async () => screen.update(React.createElement(PolicyHost, { saved: next, declared: refresh })));
  assert.deepEqual(changes, [{ id: 'role', target, change: { supportedParameters: [] } }]);
  await act(async () => policy.setThinkingFormat(null));
  assert.deepEqual(changes[1].change, { format: null });
  await act(async () => screen.update(React.createElement(PolicyHost, { saved: next, keyDraft: keyB.apiKey })));
  assert.equal(policy.policyReady, false);
  assert.equal(policy.policyBusy, false);
  assert.deepEqual(policy.thinkingPolicy, { format: 'none' });
  await act(async () => screen.unmount());
}
{
  const requests = [], addDialogs = [];
  const modelTests = [], created = [];
  const modelService = {
    fetchModelsWithConfig: input => new Promise(resolve => { requests.push({ ...input, resolve }); }),
    runConnectionTestByConfig: async input => { modelTests.push(input); return { success: true }; },
  };
  const useAddAIForm = load('src/features/assistants/presentation/management/useAddAIForm.ts', {
    '@shared/ui': { showAppDialog: dialog => addDialogs.push(dialog) },
    '@shared/prompt': {},
    '../../AIAssistantManagement': { createAIAssistant: async assistant => created.push(assistant) },
    '../../ModelServices': { getServiceThinkingPolicy: async (_url, key, model) => {
      if (model === 'unreadable') throw new Error('private-fixture');
      return key === keyB.apiKey && model === 'b-model' ? { format: 'thinking' } : undefined;
    } },
    '../../application/AIModelService': modelService,
    '../../../application/AIModelService': modelService,
  }).default;
  let form;
  function AddHost() { form = useAddAIForm({}); return null; }
  async function mountAdd() {
    let screen;
    await act(async () => { screen = renderer.create(React.createElement(AddHost)); });
    await act(async () => form.handleFillServiceConnection(keyA));
    return screen;
  }
  async function startFetch() {
    let pending;
    await act(async () => { pending = form.handleFetchModels(); });
    return { request: requests.at(-1), pending };
  }
  async function completeFetch(job, result) {
    await act(async () => { job.request.resolve(result); await job.pending; });
  }
  const modelA = { id: 'a-model', name: 'A' }, modelB = { id: 'b-model', name: 'B', supportedParameters: ['reasoning'] };
  const empty = { models: [], errorInfo: null };
  const failed = { models: [], errorInfo: { title: '模型查询失败', message: '接口不可用' } };

  const screen = await mountAdd();
  const stale = await startFetch();
  await act(async () => form.handleApiKeyChange(keyB.apiKey));
  const current = await startFetch();
  assert.deepEqual(requests.map(request => request.apiKey), [keyA.apiKey, keyB.apiKey]);
  await completeFetch(stale, { models: [modelA], errorInfo: null });
  assert.deepEqual(form.availableModels, []);
  assert.equal(form.showModelPicker, false);
  assert.equal(form.isLoadingModels, true, '旧请求结束不能解除当前查询的加载状态');
  await completeFetch(current, { models: [modelB], errorInfo: null });
  assert.deepEqual(form.availableModels, [modelB]);
  assert.equal(form.showModelPicker, true);
  assert.equal(form.isLoadingModels, false);
  await act(async () => form.handleSelectModel(modelB.id));
  assert.equal(form.selectedModel, modelB.id);
  await act(async () => form.handleTestConnection());
  assert.deepEqual(modelTests[0].requestOptions.thinkingPolicy, { format: 'thinking', supportedParameters: ['reasoning'] });
  await act(async () => form.setName('测试角色'));
  await act(async () => form.handleSave());
  assert.deepEqual(created[0].thinkingPolicy, { supportedParameters: ['reasoning'] }, '创建时由仓储合并已有格式');
  assert.equal(created[0].thinkingMode, modelTests[0].requestOptions.thinkingMode);

  await completeFetch(await startFetch(), empty);
  assert.equal(form.showModelPicker, false);
  assert.equal(addDialogs.at(-1).title, '未获取到模型');
  await completeFetch(await startFetch(), failed);
  assert.equal(addDialogs.at(-1).message, failed.errorInfo.message);
  await act(async () => form.handleModelChange(' manual-assistant '));
  await act(async () => form.handleTestConnection());
  assert.equal(modelTests[1].selectedModel, 'manual-assistant');
  assert.equal(modelTests[1].requestOptions.thinkingPolicy, undefined);
  assert.equal(form.testResult, 'success');
  await act(async () => form.handleModelChange('unreadable'));
  await act(async () => form.handleTestConnection());
  assert.equal(form.testResult, 'error');
  assert.equal(modelTests.length, 2, '读取失败不按默认参数发送');
  assert.doesNotMatch(addDialogs.at(-1).message, /private-fixture/);
  await act(async () => form.handleModelChange(' manual-assistant '));
  await act(async () => form.handleTestConnection());
  assert.equal(form.testResult, 'success');
  await act(async () => form.handleApiKeyChange('other-key'));
  assert.equal(form.selectedModel, ' manual-assistant ');
  assert.equal(form.testResult, null);

  const exiting = await startFetch();
  await act(async () => screen.unmount());
  const dialogCount = addDialogs.length;
  await completeFetch(exiting, failed);
  assert.equal(addDialogs.length, dialogCount, '卸载后返回的错误不应弹到其他页面');

  const nextScreen = await mountAdd();
  const exitingEmpty = await startFetch();
  await act(async () => nextScreen.unmount());
  await completeFetch(exitingEmpty, empty);
  assert.equal(addDialogs.length, dialogCount, '卸载后返回的空列表不应弹到其他页面');
}
{
  const requests = [];
  const errorMapping = { redactAIErrorMessage: message => message };
  const modelDiscovery = load('src/platform/ai/modelDiscovery.ts', { './errorMapping': errorMapping });
  const catalog = load('src/features/speech/application/SpeechProviderCatalog.ts');
  const speechOptions = load('src/features/speech/infrastructure/SpeechProviderOptions.ts', {
    '../application/SpeechProviderCatalog': catalog, '@platform/ai': modelDiscovery,
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    return Response.json({ data: [{ id: 'listed-model' }] });
  };
  try {
    await modelDiscovery.fetchModelList('https://custom.invalid/images-api/', 'fixture', { useConfiguredBaseURL: true });
    assert.equal(requests[0].url, 'https://custom.invalid/images-api/models');
    const signal = new AbortController().signal;
    const options = await speechOptions.listSpeechProviderOptions({ baseURL: 'https://custom.invalid', apiKey: 'fixture',
      model: '', metadataJson: '{"provider":"openaiCompatible"}' }, signal);
    assert.deepEqual(options, { models: [{ value: 'listed-model', label: 'listed-model' }], voices: [] });
    assert.equal(requests[1].url, 'https://custom.invalid/v1/models');
    assert.equal(requests[1].options.headers.Authorization, 'Bearer fixture');
    assert.equal(requests[1].options.signal, signal);
  } finally { globalThis.fetch = originalFetch; }
}
console.log('模型连接 UI：多 Key、连接分组、地址筛选、官方只读地址、站点与业务空间联动、ASR 凭据入口及迟到型号查询隔离验证通过');
