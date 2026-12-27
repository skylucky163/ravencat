/** 公共数字滚轮的刻度吸附、边界、步长、格式化、读屏增减与勿扰时间列接入回归。 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { repoRoot as root } from '../helpers/repo-root.mjs';
import assert from 'node:assert/strict';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const React = require('react');
const { act, create } = require('react-test-renderer');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function load(file, dependencies) {
  const compiled = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', compiled)((name) => {
    if (name === 'react' || name === 'react/jsx-runtime') return require(name);
    if (Object.hasOwn(dependencies, name)) return dependencies[name];
    throw new Error(`缺少测试依赖 ${name}`);
  }, module, module.exports);
  return module.exports;
}

const theme = {
  spacing: { xs: 4 },
  colors: {
    text: { primary: '#111111', secondary: '#444444', tertiary: '#777777' },
    surface: { default: '#ffffff', muted: '#eeeeee' },
    border: { light: '#dddddd', default: '#cccccc' },
    brand: { primary: '#2266ff' },
  },
};
const native = {
  ...Object.fromEntries(['View', 'Text', 'ScrollView'].map((name) => [name, name])),
  StyleSheet: { create: (styles) => styles, hairlineWidth: 1 },
};
const themed = { useThemedStyles: (factory) => factory(theme) };
const { default: WheelPicker } = load('src/shared/ui/WheelPicker.tsx', { '@shared/theme': themed, 'react-native': native });

// 滚动偏移以 44dp 为一行，吸附结果写回受控值。
function column(renderer) {
  return renderer.root.findByType('ScrollView');
}
function texts(renderer) {
  return renderer.root.findAllByType('Text').map(node => node.props.children);
}
const scrolls = [];
const nodeMock = (element) => ({ scrollTo: (options) => scrolls.push(options) });

let changed = [];
let renderer;
const render = async (props) => {
  if (renderer) await act(async () => { renderer.unmount(); });
  changed = [];
  await act(async () => {
    renderer = create(
      React.createElement(WheelPicker, { accessibilityLabel: '数值', onChange: (value) => changed.push(value), ...props }),
      { createNodeMock: nodeMock }
    );
  });
};

try {
  await render({ min: 0, max: 23, value: 5 });
  assert.deepEqual(scrolls.at(-1), { y: 5 * 44, animated: false }, '挂载时定位到当前值');
  assert.deepEqual(texts(renderer), ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21', '22', '23']);
  assert.equal(renderer.root.findByType('View').props.accessibilityRole, 'adjustable');
  assert.equal(renderer.root.findByType('View').props.accessibilityValue.now, 5);

  const scrollCountBeforeMomentum = scrolls.length;
  await act(async () => { column(renderer).props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { y: 3 * 44 } } }); });
  assert.deepEqual(changed, [3], '停止后按最近刻度回传');
  assert.equal(scrolls.length, scrollCountBeforeMomentum, '用户滚动回传不回写滚动位置，避免打断惯性');
  assert.equal(column(renderer).props.onScrollEndDrag, undefined, '惯性中途不提前回传');
  await act(async () => {
    renderer.update(React.createElement(WheelPicker, { accessibilityLabel: '数值', min: 0, max: 23, value: 3, onChange: (value) => changed.push(value) }));
  });
  assert.equal(scrolls.length, scrollCountBeforeMomentum, '受控值回写自身滚动结果时不重新定位');
  await act(async () => { column(renderer).props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { y: 3 * 44 } } }); });
  assert.deepEqual(changed, [3], '同一刻度不重复触发');
  await act(async () => { column(renderer).props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { y: 3 * 44 + 20 } } }); });
  assert.deepEqual(scrolls.at(-1), { y: 3 * 44, animated: true }, '偏移未落在行上时平滑吸附');
  assert.deepEqual(changed, [3], '吸附到同一刻度不重复回传');
  await act(async () => {
    renderer.update(React.createElement(WheelPicker, { accessibilityLabel: '数值', min: 0, max: 23, value: 8, onChange: (value) => changed.push(value) }));
  });
  assert.deepEqual(scrolls.at(-1), { y: 8 * 44, animated: false }, '外部更新值时定位到对应行');
  await act(async () => { column(renderer).props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { y: 99999 } } }); });
  assert.deepEqual(changed, [3, 23], '超出末端时夹到最大值');
  assert.deepEqual(scrolls.at(-1), { y: 23 * 44, animated: true }, '越界后吸附到最大值行');
  await act(async () => { column(renderer).props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { y: -80 } } }); });
  assert.deepEqual(changed, [3, 23, 0], '负偏移夹到最小值');

  await render({ min: 10, max: 20, step: 5, value: 10, formatValue: (value) => `${value} 分钟` });
  assert.deepEqual(texts(renderer), ['10 分钟', '15 分钟', '20 分钟']);
  assert.equal(renderer.root.findByType('View').props.accessibilityValue.text, '10 分钟');
  await act(async () => { column(renderer).props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { y: 2 * 44 } } }); });
  assert.deepEqual(changed, [20], '步长按索引映射回数值');
  const stepped = (value) => React.createElement(WheelPicker, {
    accessibilityLabel: '数值', min: 10, max: 20, step: 5, value, formatValue: (item) => `${item} 分钟`,
    onChange: (next) => changed.push(next),
  });
  await act(async () => { renderer.update(stepped(20)); });
  await act(async () => { renderer.root.findByType('View').props.onAccessibilityAction({ nativeEvent: { actionName: 'decrement' } }); });
  assert.deepEqual(changed, [20, 15], '读屏减一按步长回传');
  await act(async () => { renderer.update(stepped(15)); });
  assert.deepEqual(scrolls.at(-1), { y: 1 * 44, animated: false }, '读屏调整后的新值定位到对应行');
  await act(async () => { renderer.root.findByType('View').props.onAccessibilityAction({ nativeEvent: { actionName: 'increment' } }); });
  assert.deepEqual(changed, [20, 15, 20], '读屏加一按步长回传');
  await act(async () => { renderer.update(stepped(20)); });
  await act(async () => { renderer.root.findByType('View').props.onAccessibilityAction({ nativeEvent: { actionName: 'increment' } }); });
  assert.deepEqual(changed, [20, 15, 20], '读屏加一不越过最大值');

  await render({ min: 0, max: 0, value: 0 });
  assert.deepEqual(texts(renderer), ['0']);
  await act(async () => { renderer.root.findByType('View').props.onAccessibilityAction({ nativeEvent: { actionName: 'increment' } }); });
  assert.deepEqual(changed, [], '单值范围不产生越界变更');

  await act(async () => { renderer.unmount(); });
  const { QuietHoursWheel } = load('src/features/companion/presentation/CompanionControls.tsx', {
    '@shared/theme': themed,
    '@shared/ui': { WheelPicker },
    'react-native': native,
  });
  let quiet = 23 * 60;
  await act(async () => {
    renderer = create(React.createElement(QuietHoursWheel, { label: '开始', value: quiet, onChange: (value) => { quiet = value; } }), { createNodeMock: nodeMock });
  });
  const columns = renderer.root.findAllByType('ScrollView');
  assert.equal(columns.length, 2);
  const labels = renderer.root.findAllByType('View').map(node => node.props.accessibilityLabel).filter(Boolean);
  assert.deepEqual(labels, ['开始小时', '开始分钟']);
  assert.equal(renderer.root.findAllByType('Text').filter(node => typeof node.props.children === 'string' && /^\d\d$/.test(node.props.children)).length, 84);
  await act(async () => { columns[0].props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { y: 1 * 44 } } }); });
  assert.equal(quiet, 60 + 0, '小时列换算为分钟');
  await act(async () => {
    renderer.update(React.createElement(QuietHoursWheel, { label: '开始', value: quiet, onChange: (value) => { quiet = value; } }));
  });
  await act(async () => { renderer.root.findAllByType('ScrollView')[1].props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { y: 30 * 44 } } }); });
  assert.equal(quiet, 60 + 30, '分钟列保留小时部分');
  assert.equal(renderer.root.findAllByType('View').filter(node => node.props.pointerEvents === 'none').length, 0, '不再绘制选中背景条');

  console.log('通过：数字滚轮吸附、边界、步长、格式化、读屏增减、外部值同步与勿扰时间列接入。');
} finally {
  if (renderer) await act(async () => { renderer.unmount(); });
}
