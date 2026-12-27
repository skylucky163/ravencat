/** 对话页面偏好自动保存，聊天背景保持独立提交流程。 */
// 对话设置页面 - 主组件（组装层）

import React from 'react';
import {
  Text,
  ScrollView,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import NavigationHeader from '@shared/ui/NavigationHeader';
import { KeyboardAvoidingContainer, ToggleField } from '@shared/ui';
import { AutoSaveErrors } from '@shared/ui/AutoSaveErrors';
import useChatSettings from './useChatSettings';
import { createStyles } from './chatSettingsStyles';
import { getChatInteractionProfile, ThemedSurface, useTheme, useThemedStyles } from '@shared/theme';
import { createCommonStyles } from '@shared/ui/commonStyles';
import type { AIProfile } from '@features/assistants';
import ChatWallpaperSettings from '../messages/components/ChatWallpaperSettings';
import { LongPasteToggle } from '../messages/components/LongPasteToggle';

interface ChatSettingsProps {
  aiAssistant: AIProfile;
  chatBackgroundKey?: string | null;
  onBack?: (updatedAI?: Partial<AIProfile>) => void;
  onUpdated?: (updatedAI: Partial<AIProfile>) => void;
}

/**
 * 对话设置页面主组件
 * @param aiAssistant - 当前 AI 助手数据
 * @param onBack - 返回回调
 * @param onUpdated - 更新成功回调
 */
export default function ChatSettings({ aiAssistant, chatBackgroundKey, onBack, onUpdated }: ChatSettingsProps) {
  const theme = useTheme();
  const interactionProfile = getChatInteractionProfile(theme);
  const canUseMultipleBubbles = interactionProfile.enableAssistantMessageSegmentation;
  const styles = useThemedStyles(createStyles);
  const commonStyles = React.useMemo(() => createCommonStyles(theme), [theme]);

  const {
    allowMultipleBubbles,
    setAllowMultipleBubbles,
    streamingReply,
    setStreamingReply,
    showTokenUsage,
    setShowTokenUsage,
    showActionSteps,
    setShowActionSteps,
    manualReply,
    setManualReply,
    settingsErrors,
    infoSaveError, blocked, flush, back, restoreInfo,
  } = useChatSettings({ aiAssistant, onBack, onUpdated });

  return (
    <SafeAreaView style={commonStyles.screenContainer} edges={['top', 'left', 'right']}>
      <KeyboardAvoidingContainer style={commonStyles.screenContainer}>
        <NavigationHeader title="对话设置" onGoBack={back} />

        <ScrollView style={commonStyles.screenContainer} showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
          <Text style={styles.sectionLabel}>发送设置</Text>
          <ThemedSurface variant="card" style={styles.toggleCard}>
            <ToggleField
              layout="inline"
              style={styles.toggleRow}
              label="手动召唤回复"
              hint="开启后可连续发送文字和附件，点召唤再一起回复；关闭后发送即回复"
              value={manualReply}
              onValueChange={setManualReply}
            />
            <LongPasteToggle style={styles.lastToggleRow} />
          </ThemedSurface>

          {/* 气泡数量只影响客户端自动分段，不改变聊天输出格式要求。 */}
          <Text style={styles.sectionLabel}>回复显示</Text>
          <ThemedSurface variant="card" style={styles.toggleCard}>
            <ToggleField
              layout="inline"
              style={styles.toggleRow}
              label="流式输出"
              hint="边生成边显示 · 下一轮回复生效"
              value={streamingReply ?? interactionProfile.preferStreamingReply}
              onValueChange={setStreamingReply}
            />
            <ToggleField
              layout="inline"
              style={styles.toggleRow}
              label="允许多气泡回复"
              hint={canUseMultipleBubbles
                ? '按自然段落拆分，可与流式同时开启'
                : '当前主题使用单气泡，切回支持分段的主题后恢复原设置'}
              value={canUseMultipleBubbles && allowMultipleBubbles}
              disabled={!canUseMultipleBubbles}
              onValueChange={setAllowMultipleBubbles}
            />
            <ToggleField
              layout="inline"
              style={styles.toggleRow}
              label="显示行动步骤"
              hint="查看思考与工具执行过程"
              value={showActionSteps}
              onValueChange={setShowActionSteps}
            />
            <ToggleField
              layout="inline"
              style={styles.lastToggleRow}
              label="显示 Token 用量"
              hint="在回复下方查看消耗与缓存命中"
              value={showTokenUsage}
              onValueChange={setShowTokenUsage}
            />
          </ThemedSurface>
          <AutoSaveErrors error={infoSaveError} blocked={blocked && Object.keys(settingsErrors).length > 0}
            retry={() => void flush()} restore={() => void restoreInfo()} />

          <Text style={styles.sectionLabel}>背景</Text>
          <ChatWallpaperSettings chatKey={chatBackgroundKey} style={styles.backgroundCard} />
        </ScrollView>
      </KeyboardAvoidingContainer>
    </SafeAreaView>
  );
}
