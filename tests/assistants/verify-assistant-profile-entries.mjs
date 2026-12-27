/** 验证 AI 个人主页入口顺序与每项导航意图回调。 */
import { repoRoot as root } from '../helpers/repo-root.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { act, create } from 'react-test-renderer';
import ts from 'typescript';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function load(relativePath, dependencies = {}) {
  const filename = path.join(root, relativePath);
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    fileName: filename,
  }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', compiled)(name => {
    if (name === 'react') return React;
    if (name === 'react/jsx-runtime') return jsxRuntime;
    assert.ok(Object.hasOwn(dependencies, name), `${relativePath} 缺少依赖 ${name}`);
    return dependencies[name];
  }, module, module.exports);
  return module.exports;
}

const native = {
  Pressable: 'Pressable',
  Text: 'Text',
  View: 'View',
  StyleSheet: { create: styles => styles, hairlineWidth: 0.5 },
};
const theme = {
  colors: {
    surface: { default: '#ffffff' },
    text: { primary: '#111111' },
    border: { light: '#dddddd' },
  },
  effects: { glass: { enabled: false } },
  spacing: { lg: 16 },
  radius: { lg: 16 },
};
const sharedTheme = { ThemedSurface: 'ThemedSurface', useThemedStyles: factory => factory(theme) };
const styles = load('src/features/assistants/presentation/profile/AssistantProfileEntries.styles.ts', { 'react-native': native });
const { default: AssistantProfileEntries } = load('src/features/assistants/presentation/profile/AssistantProfileEntries.tsx', {
  'react-native': native,
  '@shared/theme': sharedTheme,
  './AssistantProfileEntries.styles': styles,
});

const clicks = [];
const props = Object.fromEntries([
  'onOpenProfile', 'onOpenMoments', 'onOpenCodeLibrary', 'onOpenActivity', 'onOpenLonging', 'onOpenSchedule',
].map(name => [name, () => { clicks.push(name); }]));
let renderer;
const readText = node => typeof node === 'string' ? node : node.children.map(readText).join('');
const findEntry = title => {
  const entries = renderer.root.findAll(node => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === title);
  assert.equal(entries.length, 1, `${title} 应有唯一可点击入口`);
  return entries[0];
};

try {
  await act(async () => { renderer = create(React.createElement(AssistantProfileEntries, props)); });
  const expected = ['个人', '时刻', '作品库', '最近活动', '思念引擎', '日程安排'];
  const visible = renderer.root.findAllByType('Text').map(node => readText(node));
  assert.deepEqual(visible, expected, '主页入口必须按指定顺序展示六项');
  const callbackNames = ['onOpenProfile', 'onOpenMoments', 'onOpenCodeLibrary', 'onOpenActivity', 'onOpenLonging', 'onOpenSchedule'];
  for (const [index, title] of expected.entries()) {
    await act(async () => { findEntry(title).props.onPress(); });
    assert.equal(clicks.length, index + 1, `${title} 单次点击只触发一次回调`);
    assert.equal(clicks.at(-1), callbackNames[index], `${title} 必须触发自己的回调`);
  }
  console.log('AI 个人主页入口验证通过：六项顺序可见，点击分别且仅触发一次正确回调。');
} finally {
  if (renderer) await act(async () => { renderer.unmount(); });
}
