import { getAssistantDisplayName } from '../../../AssistantNickname';

import React, { useCallback, useMemo, type ReactNode } from 'react';
import { View, ScrollView } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { AIProfile } from '../../../domain/AIProfile';

import { ThemedSurface, useTheme } from '@shared/theme';
import NavigationHeader from '@shared/ui/NavigationHeader';
import { KeyboardAvoidingContainer, ModelPickerModal, Button, InputField, ToggleField, AIInfoCard, NumberField, showAppDialog, type AppDialogButton, type AppDialogTone } from '@shared/ui';
import useModelSettings from './useModelSettings';
import { useAutoSaveNavigation } from '@shared/ui/useAutoSaveDraft';
import { useAutoSaveFeedback } from '@shared/ui/useAutoSaveFeedback';
import { AutoSaveErrors } from '@shared/ui/AutoSaveErrors';

import ModelSection from './ModelSection';
import { AssistantVoiceModelPicker } from '../AssistantVoiceModelPicker';
import MaxTokensSection, { MaxTokensFieldPicker } from './MaxTokensSection';
import ThinkingModeSection from './ThinkingModeSection';

import { createModelSettingsStyles } from './styles';
import { createCommonStyles } from '@shared/ui/commonStyles';
import ServiceConnectionPicker from '../../auxiliaryModels/ServiceConnectionPicker';

interface AIModelSettingsProps {
  aiAssistant: AIProfile;
  onBack: () => void;
  onConfigureDirectTools: () => void;
  onUpdated?: (updatedAI: Partial<AIProfile>) => void;
  auxiliaryModelSettings: ReactNode;
}

export default function AIModelSettings({
  aiAssistant,
  onBack,
  onConfigureDirectTools,
  onUpdated,
  auxiliaryModelSettings,
}: AIModelSettingsProps) {
  const theme = useTheme();
  const styles = useMemo(() => createModelSettingsStyles(theme), [theme]);
  const commonStyles = useMemo(() => createCommonStyles(theme), [theme]);
  const showAlert = useCallback((title: string, message: string, buttons?: AppDialogButton[], tone: AppDialogTone = 'info') => {
    showAppDialog({ title, message, buttons, tone });
  }, []);

  const {
    // 状态
    maxTokens,
    maxTokensField,
    tempInput,
    topPInput,
    selectedModel,
    availableModels,
    isLoadingModels,
    showModelPicker,
    isTesting,
    testResult,
    apiBaseUrl,
    apiKey,
    serviceConfigId,
    enableTools,
    thinkingMode,
    thinkingPolicy,
    policyBusy,
    policyReady,
    reasoningEffort,
    isHostAI,
    isCheckingHost,
    isChangingHost,

    // setters
    setShowModelPicker,
    setApiBaseUrl,
    setApiKey,
    setSelectedModel,
    setEnableTools,
    setThinkingMode,
    setThinkingFormat,
    setReasoningEffort,
    setMaxTokensField,

    // handlers
    handleTempChange,
    handleTopPChange,
    handleMaxTokensChange,
    handleFetchModels,
    handleSelectModel,
    handleTestConnection,
    handleHostAIToggle,
    fillServiceConnection,
    errors, saveError, commit, flush, restore, getSnapshot,
    handleReset,
  } = useModelSettings({ aiAssistant, onUpdated, onShowAlert: showAlert });

  const feedback = useAutoSaveFeedback(errors);
  const { back, leave } = useAutoSaveNavigation(flush, onBack, () => feedback.revealErrors(getSnapshot().errors));
  const blur = () => { void commit(); };
  const restoreDraft = () => { void restore().then(() => feedback.setBlocked(false)); };

  return (
    <SafeAreaView style={commonStyles.screenContainer} edges={['top', 'left', 'right']}>
      <KeyboardAvoidingContainer
        style={commonStyles.screenContainer}
        keyboardVerticalOffset={0}
      >
        <NavigationHeader title="模型设置" onGoBack={back} rightButton={feedback.blocked && (saveError || Object.keys(errors).length > 0) ? <Button title="恢复" variant="text" onPress={restoreDraft} /> : undefined} />
        <AutoSaveErrors error={saveError} blocked={feedback.blocked && Object.keys(errors).length > 0}
          retry={blur} restore={restoreDraft} />

        <ScrollView
          ref={feedback.scrollRef}
          style={commonStyles.screenContainer}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          <ThemedSurface variant="card" style={[commonStyles.formSurface, styles.contentContainer]}>
          {/* AI 信息卡片 */}
          <View style={styles.section}>
            <AIInfoCard
              name={getAssistantDisplayName(aiAssistant)}
              model={aiAssistant.model}
              avatarUrl={aiAssistant.avatar}
            />
          </View>

          {/* API 地址配置 */}
          <View style={styles.section}>
            <InputField
              label="API 地址"
              value={apiBaseUrl}
              onChangeText={setApiBaseUrl}
              onBlur={blur}
              error={errors.apiBaseUrl}
              placeholder="https://api.example.cn/v1"
              hint="支持填写 OpenAI 兼容格式地址，也支持带 /v4 的厂商地址"
              autoGrow
              autoCapitalize="none"
              autoCorrect={false}
              inputStyle={styles.borderedInput}
            />
          </View>

          {/* API Key 配置 */}
          <View style={styles.section}>
            <InputField
              label="API Key"
              value={apiKey}
              onChangeText={setApiKey}
              onBlur={blur}
              error={errors.apiKey}
              placeholder="sk-..."
              autoGrow
              autoCapitalize="none"
              inputStyle={styles.borderedInput}
            />
          </View>

          <View style={styles.section}>
            <ServiceConnectionPicker baseUrl={apiBaseUrl} apiKey={apiKey} serviceConfigId={serviceConfigId} onFill={fillServiceConnection} disabled={isTesting || isLoadingModels} />
          </View>

          {/* 模型选择 + 测试连接 */}
          <View onLayout={feedback.fieldLayout(['selectedModel'])}><ModelSection
            selectedModel={selectedModel}
            error={errors.selectedModel}
            onChangeText={value => setSelectedModel(value, false)}
            onBlur={blur}
            hasAvailableModels={availableModels.length > 0}
            isLoadingModels={isLoadingModels}
            testResult={testResult}
            isTesting={isTesting || policyBusy}
            onFetchModels={handleFetchModels}
            onShowPicker={() => setShowModelPicker(true)}
            onTestConnection={handleTestConnection}
          /></View>

          <ThinkingModeSection key={`${apiBaseUrl}:${selectedModel}:${thinkingMode}`}
            baseURL={apiBaseUrl.trim()} model={selectedModel.trim()} thinkingMode={thinkingMode}
            thinkingPolicy={thinkingPolicy} policyReady={policyReady} policyBusy={policyBusy}
            sharedConnection={!!aiAssistant.serviceConfigId} onFormatChange={setThinkingFormat}
            reasoningEffort={reasoningEffort} onModeChange={setThinkingMode} onEffortChange={setReasoningEffort}
          />

          {/* Temperature 控制 */}
          <View onLayout={feedback.fieldLayout(['tempInput'])}><NumberField
            style={[styles.section, styles.sectionLightBorder]} label="Temperature" hint="0–2，留空使用服务商默认值"
            placeholder="默认" decimal value={tempInput} onChangeText={handleTempChange}
            onBlur={blur} error={errors.tempInput} maxLength={5}
          /></View>

          {/* Top P 控制 */}
          <View onLayout={feedback.fieldLayout(['topPInput'])}><NumberField
            style={[styles.section, styles.sectionLightBorder]} label="Top P" hint="0–1，留空使用服务商默认值"
            placeholder="默认" decimal value={topPInput} onChangeText={handleTopPChange}
            onBlur={blur} error={errors.topPInput} maxLength={5}
          /></View>

          {/* Max Tokens 控制 */}
          <View onLayout={feedback.fieldLayout(['maxTokens'])}><MaxTokensSection
            onBlur={blur}
            error={errors.maxTokens}
            value={maxTokens}
            onChangeText={handleMaxTokensChange}
          /></View>
          <View style={styles.section}><MaxTokensFieldPicker value={maxTokensField} onChange={setMaxTokensField} /></View>

          {/* 重置按钮 */}
          <Button
            title="重置为默认值"
            variant="outline"
            onPress={handleReset}
            style={{ margin: theme.spacing.lg }}
          />

          {/* 主理 AI 是独立关系命令，确认后立即生效，不随模型配置保存。 */}
          <View style={[styles.section, styles.sectionLightBorder]}>
            <ToggleField
              label="主理 AI"
              hint="任命或撤销在确认后立即生效。"
              value={isHostAI}
              onValueChange={(value) => void handleHostAIToggle(value)}
              disabled={isCheckingHost || isChangingHost}
            />
          </View>

          {/* 工具调用开关 */}
          <View style={[styles.section, styles.sectionLightBorder]}>
            <ToggleField
              label="允许工具调用"
              hint="星标工具可直接使用，其他已授权工具按需展开。"
              value={enableTools}
              onValueChange={setEnableTools}
            />
            {enableTools && (
              <Button title="配置特批工具" variant="secondary" onPress={() => { void leave(onConfigureDirectTools); }} />
            )}
          </View>

          <View style={[styles.section, styles.sectionLightBorder]}>
            {auxiliaryModelSettings}
            <AssistantVoiceModelPicker assistantId={aiAssistant.id} />
          </View>

          </ThemedSurface>
        </ScrollView>
      </KeyboardAvoidingContainer>

      {/* 模型选择弹窗 */}
      <ModelPickerModal
        visible={showModelPicker}
        models={availableModels}
        selectedModel={selectedModel}
        onSelect={handleSelectModel}
        onRefresh={handleFetchModels}
        onClose={() => setShowModelPicker(false)}
      />
    </SafeAreaView>
  );
}
