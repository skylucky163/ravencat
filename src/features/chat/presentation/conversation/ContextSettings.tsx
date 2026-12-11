/** 两种上下文范围沿用既有语义，固定起点只替代对应单聊的条数范围。 */
import React, { useState } from 'react';
import { ScrollView, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ContextLimitsApply, getAssistantDisplayName, type AIProfile } from '@features/assistants';
import { ThemedSurface, useThemedStyles, useTheme } from '@shared/theme';
import { Button, KeyboardAvoidingContainer, showAppDialog } from '@shared/ui';
import NavigationHeader from '@shared/ui/NavigationHeader';
import { AutoSaveErrors } from '@shared/ui/AutoSaveErrors';
import { createCommonStyles } from '@shared/ui/commonStyles';
import { clearChatToolHistory } from '../../summary/application/ChatSummary';
import ContextWindowSection from './ContextWindowSection';
import FixedChatContextSection from './FixedChatContextSection';
import HistoricalGroupsSection from './HistoricalGroupsSection';
import useContextSettings from './useContextSettings';
import { createStyles } from './chatSettingsStyles';

interface Props { aiAssistant: AIProfile; conversationId: string; onBack(): void; onChooseFixedStart(): void }

export default function ContextSettings({ aiAssistant, conversationId, onBack, onChooseFixedStart }: Props) {
  const [fixed, setFixed] = useState(false);
  const [clearing, setClearing] = useState(false);
  const styles = useThemedStyles(createStyles);
  const theme = useTheme();
  const common = React.useMemo(() => createCommonStyles(theme), [theme]);
  const settings = useContextSettings({ aiAssistant, onBack });
  const clearToolHistory = () => showAppDialog({
    title: '清除工具调用历史？',
    message: `「${getAssistantDisplayName(aiAssistant)}」之后在单聊、群聊和主动唤醒等场景中将跳过旧工具调用记录。聊天消息、行动卡片和已有摘要会保留。之后发起的工具调用会正常记录。`,
    buttons: [
      { text: '取消', style: 'cancel' },
      { text: '清除', style: 'destructive', onPress: async () => {
        setClearing(true);
        try {
          await clearChatToolHistory(aiAssistant.id);
          showAppDialog({ title: '已清除工具调用历史', tone: 'success' });
        } catch (error) {
          showAppDialog({ title: '清除失败', message: error instanceof Error ? error.message : '请稍后再试', tone: 'error' });
        } finally {
          setClearing(false);
        }
      } },
    ],
  });
  return <SafeAreaView style={common.screenContainer} edges={['top', 'left', 'right']}>
    <KeyboardAvoidingContainer style={common.screenContainer}>
      <NavigationHeader title="上下文设置" onGoBack={settings.back} help={{ sections: [
        { title: '按条数注入', body: '单聊会带入当前单聊与已参加的群。群聊会带入当前群聊、这位 AI 的单聊和其他已参加的群。背景条数设为 0 时，该类来源的原文与摘要都不带入，来源仍可继续生成摘要。\n\n开启自动摘要时，至少保留当前单聊条数的近期原文。更早的内容分批整理，摘要生成期间仍保留原文。' },
        { title: '固定消息起点', body: '在单聊长按消息并选择「固定」。从该消息到最新的原文都会带入，当前单聊条数暂不生效，自动摘要暂停生成。其他来源沿用原设置。取消固定后恢复先前条数，可在摘要设置中重新开启自动生成。已有摘要的注入仍由摘要设置控制。' },
        { title: '工具调用历史', body: '清除后，这位 AI 从下一次组装上下文起跳过旧工具调用记录。已经写入聊天正文、摘要或记忆的内容仍可继续读取。' },
        { title: '历史群聊', body: '退出或被移除时保存的历史不会接收后续群消息。可查看和开关自动带入，也可以让 AI 使用记忆工具转存为长期记忆。' },
      ] }} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        <ContextWindowSection values={settings.contextLimits} onChange={settings.handleContextLimitChange}
          onBlur={() => void settings.commit()} errors={settings.settingsErrors} fixed={fixed}>
          <ContextLimitsApply readSettings={async () => {
            if (!await settings.flush()) return null;
            return { privateContextPrimaryLimit: Number(settings.contextLimits.privatePrimary), privateContextSecondaryLimit: Number(settings.contextLimits.privateSecondary),
              groupContextPrimaryLimit: Number(settings.contextLimits.groupPrimary), groupContextSecondaryLimit: Number(settings.contextLimits.groupSecondary) };
          }} />
        </ContextWindowSection>
        <FixedChatContextSection conversationId={conversationId} onFixedChange={setFixed}
          onChoose={() => { void settings.leave(onChooseFixedStart); }} />
        <AutoSaveErrors error={settings.infoSaveError} blocked={settings.blocked && Object.keys(settings.settingsErrors).length > 0}
          retry={() => void settings.flush()} restore={() => void settings.restoreInfo()} />
        <ThemedSurface variant="card" style={styles.settingsSection}>
          <Text style={styles.rowDescription}>适用于这位 AI 的单聊、群聊和主动唤醒等场景。</Text>
          <Button title={clearing ? '正在清除…' : '清除工具调用历史'} variant="danger" disabled={clearing} onPress={clearToolHistory} />
        </ThemedSurface>
        <HistoricalGroupsSection assistantId={aiAssistant.id} />
      </ScrollView>
    </KeyboardAvoidingContainer>
  </SafeAreaView>;
}
