/** 展示单聊详情功能菜单。 */
import { getAssistantDisplayName } from '@features/assistants';

import React from 'react';
import { Download, Layers, Library, Phone, Search } from 'lucide-react-native';
import { Pressable, StyleSheet, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ThemedSurface, useTheme, useThemedStyles } from '@shared/theme';
import type { PresentationTheme } from '@shared/theme';
import NavigationHeader from '@shared/ui/NavigationHeader';
import { AIInfoCard, showAppDialog } from '@shared/ui';
import type { AIProfile } from '@features/assistants';
import { getDirectChatBlock, setDirectChatBlock } from '../../conversation/application/DirectChatBlocking';
import {
  MenuSection,
  ProtocolIcon,
  ClearHistoryIcon,
  SettingsIcon,
  ChatSettingsIcon,
  SummaryIcon,
  StatisticsIcon,
  CallHistoryIcon,
} from './AIOptionsParts';

interface AIOptionsProps {
  conversationId?: string | null;
  aiAssistant?: AIProfile | null;
  onBack?: () => void;
  onProtocolSpace?: () => void;
  onClearHistory?: () => void | Promise<void>;
  onModelSettings?: () => void;
  onOpenProfile: () => void;
  onChatSettings?: () => void;
  onContextSettings?: () => void;
  onCallSettings?: () => void;
  onChatSummary?: () => void;
  onSearchMessages?: () => void;
  onCallHistory?: () => void;
  onChatStatistics?: () => void;
  onOpenCodeLibrary?: () => void;
  onOpenConversationImport: () => void;
  onDeleteAI?: () => void | Promise<void>;
}

const createStyles = (theme: PresentationTheme) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: theme.colors.background.screen,
    },
    scrollView: {
      flex: 1,
    },
    aiInfoCard: {
      marginTop: theme.spacing.md,
      marginHorizontal: theme.spacing.lg,
      borderRadius: theme.radius.lg,
      marginBottom: theme.spacing.md,
    },
    section: {
      marginHorizontal: theme.spacing.lg,
      borderRadius: theme.radius.lg,
      overflow: 'hidden',
      marginBottom: theme.spacing.md,
    },
    menuItem: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: 16,
      borderBottomWidth: 0.5,
      borderBottomColor: theme.colors.border.light,
    },
    menuItemCenter: {
      justifyContent: 'center',
    },
    iconContainer: {
      marginRight: theme.spacing.md,
    },
    iconBox: {
      width: 32,
      height: 32,
      justifyContent: 'center',
      alignItems: 'center',
    },
    content: {
      flex: 1,
    },
    contentCenter: {
      flex: 0,
    },
    title: {
      fontSize: 16,
      color: theme.colors.text.primary,
      fontWeight: '400',
    },
    dangerTitle: {
      color: theme.colors.feedback.error,
    },
  });

export default function AIOptions({
  conversationId,
  aiAssistant,
  onBack,
  onProtocolSpace,
  onClearHistory,
  onModelSettings,
  onOpenProfile,
  onChatSettings,
  onContextSettings,
  onCallSettings,
  onChatSummary,
  onSearchMessages,
  onCallHistory,
  onChatStatistics,
  onOpenCodeLibrary,
  onOpenConversationImport,
  onDeleteAI,
}: AIOptionsProps) {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const assistantId = aiAssistant?.id;
  const [blockedByUser, setBlockedByUser] = React.useState<boolean | null>(null);
  React.useEffect(() => {
    if (!assistantId) return;
    let active = true;
    void getDirectChatBlock(assistantId).then(block => {
      if (active) setBlockedByUser(block.userAt !== null);
    }).catch(error => {
      if (active) showAppDialog({ title: '无法读取拉黑状态', message: error instanceof Error ? error.message : '请稍后重试。', tone: 'error' });
    });
    return () => { active = false; };
  }, [assistantId]);

  const handleToggleBlock = () => {
    if (!aiAssistant || blockedByUser === null) return;
    const blocked = !blockedByUser;
    const name = getAssistantDisplayName(aiAssistant);
    showAppDialog({
      title: blocked ? '拉黑该 AI' : '解除拉黑',
      message: blocked ? `确定拉黑「${name}」吗？` : `确定解除对「${name}」的拉黑吗？`,
      tone: blocked ? 'warning' : 'info',
      buttons: [
        { text: '取消', style: 'cancel' },
        {
          text: blocked ? '确认拉黑' : '确认解除',
          style: blocked ? 'destructive' : 'default',
          onPress: async () => {
            try {
              const { block } = await setDirectChatBlock(aiAssistant.id, 'user', blocked);
              setBlockedByUser(block.userAt !== null);
            } catch (error) {
              showAppDialog({ title: '拉黑设置未保存', message: error instanceof Error ? error.message : '请稍后重试。', tone: 'error' });
            }
          },
        },
      ],
    });
  };

  const handleDeleteAI = () => {
    if (!aiAssistant?.name || !onDeleteAI) return;

    showAppDialog({
      title: '移入 AI 回收站',
      message: `「${getAssistantDisplayName(aiAssistant)}」及其单聊、记忆、通话记录和自己的朋友圈将隐藏，并停止参与活动。7 天内可到「设置 → 数据管理 → AI 回收站」恢复，到期自动彻底删除。\n群聊历史、分享快照和它在别人朋友圈里的互动会保留。`,
      buttons: [
        { text: '取消', style: 'cancel' },
        {
          text: '移入回收站',
          style: 'destructive',
          onPress: onDeleteAI,
        },
      ],
    });
  };

  const handleClearHistory = () => {
    if (!onClearHistory) return;
    showAppDialog({
      title: '清除聊天记录',
      message: '将永久删除与当前 AI 的全部聊天记录，包括此前隐藏的消息和重写版本，无法撤销。\n聊天摘要和记忆空间的内容会继续保留。',
      buttons: [
        { text: '取消', style: 'cancel' },
        {
          text: '清除',
          style: 'destructive',
          onPress: () => {
            void Promise.resolve(onClearHistory()).catch((error) => {
              showAppDialog({ title: '清除失败', message: error instanceof Error ? error.message : '请稍后再试。', tone: 'error' });
            });
          },
        },
      ],
    });
  };

  const settingsMenuItems = [
    {
      key: 'model-settings',
      icon: <SettingsIcon color={theme.colors.brand.primary} />,
      title: '模型设置',
      onPress: onModelSettings,
    },
    {
      key: 'chat-settings',
      icon: <ChatSettingsIcon color={theme.colors.brand.primary} />,
      title: '对话设置',
      onPress: onChatSettings,
    },
    {
      key: 'context-settings',
      icon: <View style={styles.iconBox}><Layers size={22} color={theme.colors.brand.primary} /></View>,
      title: '上下文设置',
      onPress: onContextSettings,
    },
  ];

  const callMenuItems = [
    {
      key: 'call-settings',
      icon: <View style={styles.iconBox}><Phone size={22} color={theme.colors.brand.primary} /></View>,
      title: '通话设置',
      onPress: onCallSettings,
    },
    {
      key: 'call-history',
      icon: <CallHistoryIcon color={theme.colors.brand.primary} />,
      title: '通话记录',
      onPress: onCallHistory,
    },
  ];

  const primaryMenuItems = [
    {
      key: 'code-library', icon: <View style={styles.iconBox}><Library size={22} color={theme.colors.brand.primary} /></View>,
      title: '作品库', onPress: onOpenCodeLibrary,
    },
    {
      key: 'protocol-space',
      icon: <ProtocolIcon color={theme.colors.brand.primary} />,
      title: '协议空间',
      onPress: onProtocolSpace,
    },
    ...(conversationId ? [{
      key: 'chat-summary', icon: <SummaryIcon color={theme.colors.brand.primary} />,
      title: '聊天摘要', onPress: onChatSummary,
    }] : []),
    {
      key: 'conversation-import', icon: <View style={styles.iconBox}><Download size={22} color={theme.colors.brand.primary} /></View>,
      title: '对话导入', onPress: onOpenConversationImport,
    },
    ...(conversationId ? [{
      key: 'chat-statistics', icon: <StatisticsIcon color={theme.colors.brand.primary} />,
      title: '相遇痕迹', onPress: onChatStatistics,
    }] : []),
    ...(conversationId ? [{
      key: 'search-messages', icon: <View style={styles.iconBox}><Search size={22} color={theme.colors.brand.primary} /></View>,
      title: '搜索聊天记录', onPress: onSearchMessages,
    }] : []),
    {
      key: 'clear-history',
      icon: <ClearHistoryIcon color={theme.colors.brand.primary} />,
      title: '清除聊天记录',
      onPress: handleClearHistory,
    },
  ];

  const dangerMenuItems = [
    ...(assistantId && blockedByUser !== null ? [{
      key: 'direct-block',
      title: blockedByUser ? '解除拉黑' : '拉黑该 AI',
      onPress: handleToggleBlock,
      danger: !blockedByUser,
      center: true,
    }] : []),
    {
      key: 'delete-ai',
      title: '删除当前 AI',
      onPress: handleDeleteAI,
      danger: true,
      center: true,
    },
  ];

  return (
    <SafeAreaView style={styles.container} edges={['top', 'left', 'right']}>
      <NavigationHeader title="更多" onGoBack={onBack} />

      <ScrollView style={styles.scrollView} showsVerticalScrollIndicator={false}>
        <ThemedSurface variant="card" style={styles.aiInfoCard}>
          <Pressable accessibilityRole="button" accessibilityLabel="打开 AI 个人主页"
            accessibilityHint="进入主页后可编辑资料与人设" onPress={onOpenProfile}>
            <AIInfoCard
              name={aiAssistant?.name || 'AI助手'}
              model={aiAssistant?.model || '默认模型'}
              avatarUrl={aiAssistant?.avatar}
            />
          </Pressable>
        </ThemedSurface>
        <MenuSection items={settingsMenuItems} styles={styles} />
        <MenuSection items={callMenuItems} styles={styles} />
        <MenuSection items={primaryMenuItems} styles={styles} />
        <MenuSection items={dangerMenuItems} styles={styles} />
      </ScrollView>
    </SafeAreaView>
  );
}
