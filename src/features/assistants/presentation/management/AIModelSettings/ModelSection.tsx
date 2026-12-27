// 模型选择 + 测试连接区块

import React from 'react';
import { View } from 'react-native';
import { useThemedStyles } from '@shared/theme';
import { Button, ModelPickerField } from '@shared/ui';
import { createModelSettingsStyles } from './styles';

interface ModelSectionProps {
  selectedModel: string;
  hasAvailableModels: boolean;
  isLoadingModels: boolean;
  testResult: 'success' | 'error' | 'param_error' | null;
  isTesting: boolean;
  error?: string;
  onChangeText: (value: string) => void;
  onBlur: () => void;
  onFetchModels: () => void;
  onShowPicker: () => void;
  onTestConnection: () => void;
}

export default function ModelSection({
  selectedModel,
  hasAvailableModels,
  isLoadingModels,
  testResult,
  isTesting,
  error,
  onChangeText,
  onBlur,
  onFetchModels,
  onShowPicker,
  onTestConnection,
}: ModelSectionProps) {
  const styles = useThemedStyles(createModelSettingsStyles);

  const getButtonText = () => {
    if (testResult === 'success') return '连接正常';
    if (testResult === 'error') return '连接失败';
    if (testResult === 'param_error') return '参数错误';
    return '测试连接';
  };

  const testVariant = testResult === 'error' || testResult === 'param_error' ? 'danger' : 'primary';

  return (
    <View style={styles.section}>
      <ModelPickerField label="模型名称" value={selectedModel} placeholder="模型 ID"
        error={error} onChangeText={onChangeText} onBlur={onBlur} loading={isLoadingModels}
        onPress={hasAvailableModels ? onShowPicker : onFetchModels} />

      {selectedModel.trim() ? (
        <Button
          title={getButtonText()}
          onPress={onTestConnection}
          disabled={isTesting}
          variant={testVariant}
          style={{ width: '100%' }}
        />
      ) : null}
    </View>
  );
}
