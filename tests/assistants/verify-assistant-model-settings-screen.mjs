/** 独立模型设置页按助手读取、状态分支与既有表单衔接行为。 */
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

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

const react = { ...React, default: React };
const listeners = new Set();
const requestedIds = [];
const profileA = { id: 'assistant-a', agentId: 'agent-a', name: '助手 A', model: 'model-a' };
const profileB = { id: 'assistant-b', agentId: 'agent-b', name: '助手 B', model: 'model-b' };
let readResult = profileA;
let failRead = false;
let pendingRead = null;
const commands = {
  getAIAssistantById: id => {
    requestedIds.push(id);
    if (pendingRead) return pendingRead.promise;
    return failRead ? Promise.reject(new Error('读取失败')) : Promise.resolve(readResult);
  },
  subscribeAIAssistantUpdated: listener => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  subscribeAssistantLifecycleChanged: () => () => {},
};
const { useAIAssistantProfile } = load('src/features/assistants/presentation/profile/useAIAssistantProfile.ts', {
  react,
  '../../AIAssistantManagement': commands,
});
const { default: Screen } = load('src/features/assistants/presentation/profile/AssistantModelSettingsScreen.tsx', {
  react,
  'react-native': { ActivityIndicator: 'ActivityIndicator', Text: 'Text', View: 'View' },
  'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
  '@shared/theme': { useThemedStyles: () => ({ screen: {}, loading: {}, empty: {} }) },
  '@shared/ui': { Button: 'Button', EmptyState: 'EmptyState' },
  '@shared/ui/NavigationHeader': { default: 'NavigationHeader' },
  '../management/AIModelSettings': { default: 'AIModelSettings' },
  './AssistantProfile.styles': { createAssistantProfileStyles: () => ({}) },
  './useAIAssistantProfile': { useAIAssistantProfile },
});

const auxiliaryModelSettings = React.createElement('AuxiliaryModelSettings', { owner: 'host' });
let backCount = 0;
const onBack = () => { backCount += 1; };
let renderer = null;
const onConfigureDirectTools = () => {};
const props = aiId => ({ aiId, onBack, onConfigureDirectTools, auxiliaryModelSettings });
const mount = async aiId => {
  await act(async () => { renderer = create(React.createElement(Screen, props(aiId))); });
};
const unmount = async () => {
  if (!renderer) return;
  const current = renderer;
  renderer = null;
  await act(async () => { current.unmount(); });
};
const modelForms = () => renderer.root.findAllByType('AIModelSettings');

try {
  pendingRead = deferred();
  await mount('assistant-a');
  assert.deepEqual(requestedIds, ['assistant-a'], '设置目标直接来自页面助手 ID');
  assert.equal(renderer.root.findAllByType('ActivityIndicator').length, 1);
  assert.equal(modelForms().length, 0, '读取期间不挂载模型表单');
  renderer.root.findByType('NavigationHeader').props.onGoBack();
  assert.equal(backCount, 1, '加载状态仍可返回');

  const initialRead = pendingRead;
  pendingRead = null;
  await act(async () => {
    initialRead.resolve(profileA);
    await initialRead.promise;
  });
  let form = renderer.root.findByType('AIModelSettings');
  assert.equal(form.props.aiAssistant, profileA);
  assert.equal(form.props.onBack, onBack);
  assert.equal(form.props.onConfigureDirectTools, onConfigureDirectTools);
  assert.equal(form.props.auxiliaryModelSettings, auxiliaryModelSettings, 'Host 插槽原样交给既有表单');
  form.props.onBack();
  assert.equal(backCount, 2);

  const updatedA = { ...profileA, model: 'updated-model' };
  await act(async () => {
    for (const listener of listeners) listener(updatedA);
  });
  assert.equal(renderer.root.findByType('AIModelSettings').props.aiAssistant, updatedA, '提交事实更新既有表单资料');

  readResult = profileB;
  await act(async () => { renderer.update(React.createElement(Screen, props('assistant-b'))); });
  form = renderer.root.findByType('AIModelSettings');
  assert.equal(form.props.aiAssistant, profileB, '切换助手后表单使用新目标');
  assert.deepEqual(requestedIds, ['assistant-a', 'assistant-b']);
  await unmount();
  assert.equal(listeners.size, 0);

  failRead = true;
  await mount('assistant-a');
  assert.equal(modelForms().length, 0, '读取失败不挂载可编辑模型页');
  assert.equal(renderer.root.findByType('Button').props.title, '重试');
  failRead = false;
  readResult = updatedA;
  await act(async () => { renderer.root.findByType('Button').props.onPress(); });
  assert.equal(renderer.root.findByType('AIModelSettings').props.aiAssistant, updatedA, '重试复用既有资料读取');
  await unmount();

  readResult = null;
  await mount('missing-assistant');
  assert.equal(renderer.root.findByType('EmptyState').props.title, '找不到这个 AI');
  assert.equal(modelForms().length, 0, '助手不存在不挂载模型表单');
} finally {
  await unmount();
}

assert.equal(listeners.size, 0, '页面离开后释放资料订阅');

// 从模型开关进入特批页，受自动保存和当前 AI 身份约束。
const routes = [];
const Route = load('src/host/navigation/AssistantModelSettingsRouteContent.tsx', {
  'expo-router': { useRouter: () => ({ push: route => routes.push(route) }) },
  '@features/assistants': { AssistantModelSettingsScreen: 'SettingsScreen' },
  '@features/chat': { ChatImageModelPicker: 'ImagePicker' },
}).default;
const routeProps = Route({ aiId: profileB.id }).props;
let canSave = true;
const changes = [];
const directory = 'src/features/assistants/presentation/management/AIModelSettings/';
const reasoning = load('src/platform/ai/reasoning.ts');
const sectionDeps = {
  react,
  'react-native': { StyleSheet: { create: value => value }, Text: 'Text', View: 'View' },
  '@platform/ai': reasoning,
  '@shared/theme': { useThemedStyles: () => ({}) },
  '@shared/ui': { DropdownField: 'DropdownField', Slider: 'Slider' },
  './modelSettingsHelpers': load(directory + 'modelSettingsHelpers.ts', {
    '@shared/ui/draftValidation': load('src/shared/ui/draftValidation.ts'), '@platform/ai': reasoning,
  }),
};
const thinkingSection = load(directory + 'ThinkingModeSection.tsx', {
  ...sectionDeps, './ReasoningEffortSection': load(directory + 'ReasoningEffortSection.tsx', sectionDeps),
});
const ModelSettings = load('src/features/assistants/presentation/management/AIModelSettings/index.tsx', {
  react, 'react-native': { View: 'View', ScrollView: 'ScrollView' },
  'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
  '../../../AssistantNickname': { getAssistantDisplayName: ai => ai.name },
  '@shared/theme': { ThemedSurface: 'Surface', useTheme: () => ({ spacing: { lg: 16 } }) },
  '@shared/ui/NavigationHeader': { default: 'Header' },
  '@shared/ui': Object.fromEntries(['KeyboardAvoidingContainer', 'ModelPickerModal', 'Button', 'InputField',
    'ToggleField', 'AIInfoCard', 'NumberField'].map(name => [name, name])),
  './useModelSettings': { default: ({ aiAssistant }) => ({
    enableTools: aiAssistant.enableTools, thinkingMode: aiAssistant.thinkingMode,
    reasoningEffort: aiAssistant.reasoningEffort ?? 'auto', apiBaseUrl: aiAssistant.apiBaseUrl ?? '',
    selectedModel: aiAssistant.model ?? '', availableModels: [], errors: {}, flush: async () => canSave,
    thinkingPolicy: aiAssistant.thinkingPolicy, policyReady: aiAssistant.policyReady ?? true,
    policyBusy: aiAssistant.policyBusy ?? false, isTesting: false,
    setThinkingFormat: format => changes.push({ format }),
    setThinkingMode: thinkingMode => changes.push({ thinkingMode }),
    setReasoningEffort: reasoningEffort => changes.push({ reasoningEffort }),
    getSnapshot: () => ({ errors: {} }),
  }) },
  '@shared/ui/useAutoSaveDraft': { useAutoSaveNavigation: flush => ({ leave: async action => { if (await flush()) action(); } }) },
  '@shared/ui/useAutoSaveFeedback': { useAutoSaveFeedback: () => ({ fieldLayout() {} }) },
  '@shared/ui/AutoSaveErrors': { AutoSaveErrors: 'Errors' },
  './ModelSection': { default: 'ModelSection' }, '../AssistantVoiceModelPicker': { AssistantVoiceModelPicker: 'Voice' },
  './MaxTokensSection': { default: 'Tokens', MaxTokensFieldPicker: 'Picker' },
  './ThinkingModeSection': thinkingSection, './styles': { createModelSettingsStyles: () => ({}) },
  '@shared/ui/commonStyles': { createCommonStyles: () => ({}) },
  '../../auxiliaryModels/ServiceConnectionPicker': { default: 'Service' },
}).default;
const settings = (enableTools, overrides = {}) => React.createElement(ModelSettings, {
  ...routeProps, aiAssistant: { ...profileB, enableTools, thinkingMode: 'default', reasoningEffort: 'auto', ...overrides },
});
try {
  await act(async () => { renderer = create(settings(false)); });
  const modelNumbers = renderer.root.findAllByType('NumberField');
  assert.deepEqual(modelNumbers.map(({ props }) => [props.label, props.placeholder, props.decimal]), [
    ['Temperature', '默认', true], ['Top P', '默认', true],
  ]);
  const entry = () => renderer.root.findAllByProps({ title: '配置特批工具' });
  assert.equal(entry().length, 0);
  assert.equal(renderer.root.findByProps({ label: '思考模式' }).props.value, 'default');
  await act(async () => { renderer.update(settings(true)); });
  assert.equal(entry().length, 1);
  canSave = false;
  await act(async () => entry()[0].props.onPress());
  assert.deepEqual(routes, []);
  canSave = true;
  await act(async () => entry()[0].props.onPress());
  assert.deepEqual(routes, [{ pathname: '/prompt-center/tools', params: { assistantId: profileB.id } }]);
} finally {
  await unmount();
}

const { default: MaxTokensSection } = load('src/features/assistants/presentation/management/AIModelSettings/MaxTokensSection.tsx', {
  react,
  '@shared/ui': { NumberField: 'NumberField' },
  '@shared/theme': {
    useThemedStyles: () => ({}),
  },
  './styles': { createModelSettingsStyles: () => ({}) },
});
try {
  await act(async () => { renderer = create(React.createElement(MaxTokensSection, { value: '', onChangeText() {} })); });
  const { label, value, placeholder, hint } = renderer.root.findByType('NumberField').props;
  assert.equal(label, 'Max Tokens');
  assert.equal(value, '');
  assert.equal(placeholder, '默认');
  assert.equal(hint, '留空使用服务商默认值');
} finally {
  await unmount();
}

// 同屏观察开关与强度说明，避免各自渲染时漏掉拖动期间的矛盾。
const dropdown = () => renderer.root.findByProps({ label: '思考模式' }).props;
const formatPicker = () => renderer.root.findByProps({ label: '思考参数格式' }).props;
const slider = () => renderer.root.findByType('Slider').props;
const modeText = () => renderer.root.findAllByType('Text').map(node => node.children.join('')).join(' ');
const renderThinking = async profile => {
  await act(async () => {
    if (renderer) renderer.update(settings(false, profile));
    else renderer = create(settings(false, profile));
  });
};
try {
  const switchable = { apiBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3-32b',
    thinkingMode: 'off', reasoningEffort: 'high' };
  await renderThinking(switchable);
  assert.deepEqual(dropdown().options.map(option => option.label), ['服务商默认', '开启', '关闭']);
  assert.equal(dropdown().value, 'off');
  assert.equal(slider().disabled, true);
  await renderThinking({ ...switchable, apiBaseUrl: 'https://api.kimi.com/coding', model: 'k3.2-flash ',
    thinkingPolicy: { format: 'enable_thinking' } });
  assert.equal(renderer.root.findByType('ModelSection').props.selectedModel, 'k3.2-flash ', '不回写手输草稿');
  assert.equal(dropdown().disabled, true);
  assert.equal(dropdown().value, 'on');
  assert.equal(formatPicker().disabled, true, '官方限制不可覆盖');
  assert.equal(formatPicker().value, '', '不显示已被官方规则排除的格式');
  assert.match(modeText(), /官方规则.*reasoning_effort/);
  assert.doesNotMatch(modeText(), /enable_thinking/);
  assert.match(modeText(), /固定开启.*关闭/);
  assert.equal(slider().disabled, false);
  assert.match(slider().accessibilityValueText, /high/);
  await renderThinking(switchable);
  assert.equal(dropdown().disabled, false);
  assert.equal(dropdown().value, 'off');
  assert.equal(slider().disabled, true);
  assert.deepEqual(changes, [], '切换模型不写入模式或强度');
  await act(async () => dropdown().onChange('on'));
  assert.deepEqual(changes, [{ thinkingMode: 'on' }]);

  const router = { apiBaseUrl: ' https://openrouter.ai/api/v1 ', model: 'qwen/qwen3-32b',
    thinkingMode: 'on', reasoningEffort: 'high' };
  await renderThinking(router);
  assert.match(modeText(), /未发送强制开启.*high/);
  await act(async () => slider().onValueChange(0));
  assert.match(modeText(), /发送开启思考参数/);
  assert.doesNotMatch(modeText(), /high/);
  assert.match(slider().accessibilityValueText, /服务商默认.*不指定思考强度/);
  assert.equal(changes.length, 1, '拖动期间不保存');
  await act(async () => slider().onSlidingComplete(0));
  assert.deepEqual(changes.slice(1), [{ reasoningEffort: 'auto' }]);

  await renderThinking({ ...router, reasoningEffort: 'auto' });
  await act(async () => slider().onValueChange(4));
  assert.match(modeText(), /未发送强制开启.*high/);
  assert.match(slider().accessibilityValueText, /high/);
  await renderThinking({ ...router, thinkingMode: 'default', reasoningEffort: 'auto' });
  assert.match(modeText(), /不发送思考开关/);
  assert.match(slider().accessibilityValueText, /不指定思考强度/);
  assert.equal(changes.length, 2, '切换模式丢弃未提交的预览');

  const relay = { apiBaseUrl: 'https://relay.example/v1', model: 'alias',
    thinkingMode: 'on', reasoningEffort: 'high', serviceConfigId: 'key-a' };
  await renderThinking(relay);
  assert.equal(formatPicker().disabled, false);
  assert.equal(formatPicker().value, '');
  assert.match(modeText(), /角色共享/);
  assert.match(modeText(), /按接口与模型推断/);
  const supportedParameters = ['enable_thinking'];
  await renderThinking({ ...relay, thinkingPolicy: { supportedParameters } });
  assert.equal(formatPicker().value, '');
  assert.match(modeText(), /服务商模型列表.*enable_thinking=true/);
  assert.equal(slider().disabled, true, '仅声明开关时不发送强度');
  await act(async () => formatPicker().onChange('reasoning'));
  assert.deepEqual(changes.slice(2), [{ format: 'reasoning' }]);
  await unmount();
  await renderThinking({ ...relay, thinkingPolicy: { supportedParameters, format: 'reasoning' } });
  assert.equal(formatPicker().value, 'reasoning', '重开使用已保存的指定格式');
  assert.match(modeText(), /手动指定.*reasoning=.*effort.*high/);
  assert.equal(slider().disabled, false);
  await act(async () => slider().onValueChange(0));
  assert.match(modeText(), /手动指定.*reasoning=.*enabled/);
  assert.doesNotMatch(modeText(), /high/);
  await act(async () => slider().onSlidingComplete(0));
  await act(async () => formatPicker().onChange(''));
  assert.deepEqual(changes.at(-1), { format: null }, '恢复自动只清除手动格式');
  await renderThinking({ ...relay, thinkingPolicy: { supportedParameters } });
  assert.match(modeText(), /服务商模型列表.*enable_thinking=true/);
  await renderThinking({ ...relay, serviceConfigId: null, thinkingPolicy: { format: 'none' } });
  assert.match(modeText(), /直填连接.*重置/);
  assert.match(modeText(), /手动指定.*不发送思考参数/);
  assert.equal(slider().disabled, true);
  await renderThinking({ ...relay, policyReady: false });
  assert.equal(formatPicker().disabled, true);
  assert.equal(renderer.root.findByType('ModelSection').props.isTesting, false, '保留草稿测试能力');
  await renderThinking({ ...relay, policyBusy: true });
  assert.equal(formatPicker().disabled, true);
  assert.equal(renderer.root.findByType('ModelSection').props.isTesting, true, '策略更新期间不能使用旧格式测试');
} finally {
  await unmount();
}

console.log('独立模型设置页：助手目标、返回与插槽、加载/失败/重试/空目标、三态、格式来源与强度预览验证通过。');
