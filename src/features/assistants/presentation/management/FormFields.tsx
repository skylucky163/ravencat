import React from 'react';
import { View, Text } from 'react-native';
import { InputField, Button } from '@shared/ui';
import { useThemedStyles } from '@shared/theme';
import { createStyles } from './styles';

function useAddAIStyles() {
  const styles = useThemedStyles(createStyles);
  return { styles };
}

interface NameInputProps {
  value: string;
  onChangeText: (text: string) => void;
}

export function NameInput({ value, onChangeText }: NameInputProps) {
  const { styles } = useAddAIStyles();
  return (
    <View style={styles.section}>
      <InputField
        label="AI名称 *"
        value={value}
        onChangeText={onChangeText}
        placeholder="如：我的ai助手"
        maxLength={20}
        style={{ marginBottom: 0 }}
      />
    </View>
  );
}

interface ApiUrlInputProps {
  value: string;
  onChangeText: (text: string) => void;
}

export function ApiUrlInput({ value, onChangeText }: ApiUrlInputProps) {
  const { styles } = useAddAIStyles();
  return (
    <View style={styles.section}>
      <InputField
        label="API 地址 *"
        value={value}
        onChangeText={onChangeText}
        placeholder="https://api.example.cn/v1"
        hint="OpenAI 兼容格式的 API 地址"
        autoGrow
        style={{ marginBottom: 0 }}
      />
    </View>
  );
}

interface ApiKeyInputProps {
  value: string;
  onChangeText: (text: string) => void;
}

export function ApiKeyInput({ value, onChangeText }: ApiKeyInputProps) {
  const { styles } = useAddAIStyles();
  return (
    <View style={styles.section}>
      <InputField
        label="API Key *"
        value={value}
        onChangeText={onChangeText}
        placeholder="sk-..."
        autoGrow
        autoCapitalize="none"
        style={{ marginBottom: 0 }}
      />
    </View>
  );
}

interface TestConnectionButtonProps {
  onPress: () => void;
  isTesting: boolean;
  testResult: 'success' | 'error' | null;
}

export function TestConnectionButton({ onPress, isTesting, testResult }: TestConnectionButtonProps) {
  const { styles } = useAddAIStyles();
  const getButtonText = () => {
    if (testResult === 'success') return '连接正常';
    if (testResult === 'error') return '连接失败';
    return '测试连接';
  };

  const variant = testResult === 'error' ? 'danger' : 'primary';

  return (
    <View style={styles.section}>
      <Button
        title={getButtonText()}
        onPress={onPress}
        disabled={isTesting}
        variant={variant}
        style={{ width: '100%' }}
      />
    </View>
  );
}

interface SystemPromptInputProps {
  value: string;
  onChangeText: (text: string) => void;
}

export function SystemPromptInput({ value, onChangeText }: SystemPromptInputProps) {
  const { styles } = useAddAIStyles();
  return (
    <View style={styles.section}>
      <InputField
        label="其他"
        value={value}
        onChangeText={onChangeText}
        placeholder="可选：为这个 AI 写下身份、性格、关系或表达方式"
        hint="留空则使用模型默认行为"
        multiline
        style={{ marginBottom: 0 }}
      />
    </View>
  );
}

export function TipSection() {
  const { styles } = useAddAIStyles();
  return (
    <View style={styles.tipSection}>
      <Text style={styles.tipText}>
        可直接填写模型 ID，也可点右侧箭头从列表选择。填好后用「测试连接」验证。
      </Text>
    </View>
  );
}
