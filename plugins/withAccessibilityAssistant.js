const { withSettingsGradle } = require('expo/config-plugins');
const { mergeContents } = require('@expo/config-plugins/build/utils/generateCode');

// 独立无障碍助手以源码形式接入主构建：assistant/ 下是受 Git 跟踪的
// contract（AIDL 契约库）与 app（独立 APK）两个模块。prebuild 重新生成
// android/ 时本插件把它们注册进 settings.gradle，干净克隆可复现构建。
const assistantIncludes = `// RavenCat 无障碍助手：共享实现库、AIDL 契约库与独立 applicationId 的配套 APK
include ':assistant-contract'
project(':assistant-contract').projectDir = new File(rootDir, '../assistant/contract')
include ':assistant-core'
project(':assistant-core').projectDir = new File(rootDir, '../assistant/core')
include ':assistant-app'
project(':assistant-app').projectDir = new File(rootDir, '../assistant/app')`;

module.exports = function withAccessibilityAssistant(config) {
  return withSettingsGradle(config, (mod) => {
    mod.modResults.contents = mergeContents({
      src: mod.modResults.contents,
      newSrc: assistantIncludes,
      tag: 'ravencat-accessibility-assistant',
      anchor: /^include ':app'$/m,
      offset: 1,
      comment: '//',
    }).contents;
    return mod;
  });
};
