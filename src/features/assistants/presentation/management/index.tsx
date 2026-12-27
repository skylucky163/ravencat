import React, { useCallback, useEffect } from 'react';
import {
  ScrollView,
  Keyboard,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import NavigationHeader from '@shared/ui/NavigationHeader';
import { KeyboardAvoidingContainer, ModelPickerField, ModelPickerModal, Button } from '@shared/ui';
import useAddAIForm from './useAddAIForm';
import StepIndicator from './StepIndicator';
import {
  NameInput,
  ApiUrlInput,
  ApiKeyInput,
  SystemPromptInput,
  TestConnectionButton,
  TipSection,
} from './FormFields';
import { createStyles } from './styles';
import { createCommonStyles } from '@shared/ui/commonStyles';
import { ThemedSurface, useTheme, useThemedStyles } from '@shared/theme';
import ServiceConnectionPicker from '../auxiliaryModels/ServiceConnectionPicker';

const STEPS = ['基本信息', '填写模型', '测试连接'];



interface AddAIScreenProps {
  onBack?: () => void;
  onAdded?: () => void;
}

/**
 * 添加AI助手主组件
 */
export default function AddAIScreen({ onBack, onAdded }: AddAIScreenProps) {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const commonStyles = React.useMemo(() => createCommonStyles(theme), [theme]);

  const {
    // 表单字段
    name,
    setName,
    apiKey,
    serviceConfigId,
    apiBaseUrl,
    selectedModel,
    systemPrompt,
    setSystemPrompt,

    // 状态
    availableModels,
    isLoadingModels,
    showModelPicker,
    setShowModelPicker,
    isTesting,
    testResult,
    currentStep,

    handleApiBaseUrlChange,
    handleApiKeyChange,
    handleModelChange,
    handleFetchModels,
    handleSelectModel,
    handleTestConnection,
    handleSave, handleFillServiceConnection,
  } = useAddAIForm({ onAdded, onBack });

  useEffect(() => {
    return () => {
      Keyboard.dismiss();
    };
  }, []);

  const handleBack = useCallback(() => {
    Keyboard.dismiss();
    onBack?.();
  }, [onBack]);

  const handleSavePress = useCallback(async () => {
    Keyboard.dismiss();
    await handleSave();
  }, [handleSave]);

  const handleFetchModelsPress = useCallback(async () => {
    Keyboard.dismiss();
    await handleFetchModels();
  }, [handleFetchModels]);

  const handleOpenModelPicker = useCallback(() => {
    Keyboard.dismiss();
    setShowModelPicker(true);
  }, [setShowModelPicker]);

  const handleCloseModelPicker = useCallback(() => {
    Keyboard.dismiss();
    setShowModelPicker(false);
  }, [setShowModelPicker]);

  const handleSelectModelPress = useCallback((modelId: string) => {
    Keyboard.dismiss();
    handleSelectModel(modelId);
  }, [handleSelectModel]);

  const handleTestConnectionPress = useCallback(async () => {
    Keyboard.dismiss();
    await handleTestConnection();
  }, [handleTestConnection]);

  return (
    <SafeAreaView style={commonStyles.screenContainer} edges={['top', 'left', 'right']}>
      <KeyboardAvoidingContainer
        style={commonStyles.screenContainer}
        keyboardVerticalOffset={0}
      >
        <NavigationHeader
          title="添加AI助手"
          onGoBack={handleBack}
          rightButton={
            <Button title="保存" variant="text" onPress={handleSavePress} style={commonStyles.navSaveBtn} />
          }
        />

        <ScrollView
          style={commonStyles.screenContainer}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          <ThemedSurface variant="card" style={[commonStyles.formSurface, styles.contentContainer]}>
          {/* 步骤指示器 */}
          <StepIndicator currentStep={currentStep} steps={STEPS} />

          {/* AI名称 */}
          <NameInput value={name} onChangeText={setName} />

          <View style={styles.section}>
            <ServiceConnectionPicker baseUrl={apiBaseUrl} apiKey={apiKey} serviceConfigId={serviceConfigId} onFill={handleFillServiceConnection} disabled={isTesting || isLoadingModels} />
          </View>

          {/* API 地址 */}
          <ApiUrlInput
            value={apiBaseUrl}
            onChangeText={handleApiBaseUrlChange}
          />

          {/* API Key */}
          <ApiKeyInput value={apiKey} onChangeText={handleApiKeyChange} />

          <View style={styles.section}><ModelPickerField label="模型名称" value={selectedModel} placeholder="模型 ID"
            onChangeText={handleModelChange} loading={isLoadingModels}
            onPress={availableModels.length ? handleOpenModelPicker : handleFetchModelsPress} /></View>

          {/* 测试连接 */}
          {selectedModel.trim() ? (
            <TestConnectionButton
              onPress={handleTestConnectionPress}
              isTesting={isTesting}
              testResult={testResult}
            />
          ) : null}

          {/* 其他资料 */}
          <SystemPromptInput
            value={systemPrompt}
            onChangeText={setSystemPrompt}
          />

          {/* 提示信息 */}
          <TipSection />
          </ThemedSurface>
        </ScrollView>
      </KeyboardAvoidingContainer>

      {/* 模型选择弹窗 */}
      <ModelPickerModal
        visible={showModelPicker}
        models={availableModels}
        selectedModel={selectedModel}
        onSelect={handleSelectModelPress}
        onClose={handleCloseModelPicker}
        onRefresh={handleFetchModelsPress}
      />

    </SafeAreaView>
  );
}

export { default as StepIndicator } from './StepIndicator';
export { default as useAddAIForm } from './useAddAIForm';
export * from './FormFields';
