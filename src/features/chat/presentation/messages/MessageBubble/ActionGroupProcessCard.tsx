/** 渲染一个按时间线连续分段得到的 Agent 行动步骤。 */

import React, { memo, useCallback, useMemo } from 'react';
import { useMappingHelper, useRecyclingState } from '@shopify/flash-list';
import {
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { ChevronDown, ChevronRight } from 'lucide-react-native';

import {
  getMessageSticker,
  getMessageVoice,
  isToolStatusMessageMetadata,
  parseMessageMetadata,
} from '@features/chat/messages/domain';
import { getAgentTimelineRenderKey } from '@features/chat/messages/application/AgentTransientTimeline';
import type { ActionGroupPresentationItem } from '../components/chatActionGrouping';
import { isReasoningInProgress } from '../components/chatMessageRenderUtils';
import { useReasoningExpansion } from '../components/reasoningExpansionState';
import {
  getChatInteractionProfile,
  useTheme,
  type PresentationTheme,
} from '@shared/theme';
import { createMessageBubbleStyles } from './styles';
import OfficialReplicaProcessCard from './OfficialReplicaProcessCard';
import { ReasoningHeader } from './ReasoningHeader';
import StickerMessageCard from './StickerMessageCard';
import VoiceMessageCard from './VoiceMessageCard';
import {
  BubbleTextContent,
  COMMON_PLAIN_TEXT_STYLE,
  MOON_KIMI_AI_PARAGRAPH_SPACING,
  createMarkdownStylePreset,
} from './MessageBubbleContent';

interface ActionGroupProcessCardProps {
  group: ActionGroupPresentationItem;
  onTurnLongPress?: (runId: string, position: { x: number; y: number }) => void;
  onNestedScrollActiveChange?: (isActive: boolean) => void;
}

function createActionGroupStyles(theme: PresentationTheme) {
  return StyleSheet.create({
    container: {
      alignSelf: 'flex-start',
      width: '100%',
      paddingHorizontal: theme.spacing.lg,
    },
    officialWrapper: {
      width: '100%',
    },
    defaultCard: {
      width: '100%',
      marginVertical: theme.spacing.xs,
    },
    defaultHeader: {
      // 标题整行拥有点击，不把触摸目标限制在短标签的文字宽度内。
      alignSelf: 'stretch',
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.sm,
    },
    defaultChevron: {
      width: 16,
      marginRight: theme.spacing.xs,
      color: theme.colors.text.secondary,
      fontSize: theme.typography.bodySmall.fontSize,
      lineHeight: 20,
    },
    defaultLabel: {
      color: theme.colors.text.secondary,
      fontSize: theme.typography.bodySmall.fontSize,
      lineHeight: 20,
    },
    defaultBody: {
      // 气泡包装层按内容左对齐，步骤正文必须占满可用宽度，才能分配工具文字的 flex 空间。
      alignSelf: 'stretch',
      marginTop: theme.spacing.xs,
      marginLeft: theme.spacing.md,
      paddingLeft: theme.spacing.md,
      borderLeftWidth: StyleSheet.hairlineWidth,
      borderLeftColor: theme.colors.border.default,
    },
    child: {
      paddingVertical: theme.spacing.xs,
    },
    childWithDivider: {
      paddingTop: theme.spacing.md,
      paddingBottom: theme.spacing.xs,
      marginTop: theme.spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.colors.border.default,
    },
    blockedMessageHeader: {
      minHeight: 44,
      marginLeft: 0,
      marginBottom: 0,
    },
    stepRow: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 24,
    },
    reasoningRow: {
      alignSelf: 'stretch',
      minHeight: 44,
      paddingRight: theme.spacing.sm,
    },
    stepIcon: {
      marginRight: theme.spacing.sm,
    },
    stepText: {
      flex: 1,
      fontSize: theme.typography.bodySmall.fontSize,
      lineHeight: 20,
      color: theme.colors.text.secondary,
    },
    reasoningChevron: {
      marginLeft: theme.spacing.sm,
    },
  });
}

function ActionGroupDisclosure({ stepKey, styles, iconColor, renderBody, blockedMessage }: {
  stepKey: string;
  styles: ReturnType<typeof createActionGroupStyles>;
  iconColor: string;
  renderBody: () => React.ReactElement;
  blockedMessage?: boolean;
}) {
  const [isExpanded, handleToggle] = useReasoningExpansion(`action-reasoning:${stepKey}`);
  const Chevron = isExpanded ? ChevronDown : ChevronRight;
  return (
    <>
      {blockedMessage ? (
        <ReasoningHeader
          isExpanded={isExpanded}
          onToggle={handleToggle}
          style={styles.blockedMessageHeader}
          label="屏蔽的消息"
        />
      ) : (
        <TouchableOpacity
          style={[styles.stepRow, styles.reasoningRow]}
          accessibilityRole="button"
          accessibilityLabel="思维链"
          accessibilityState={{ expanded: isExpanded }}
          onPress={handleToggle}
          activeOpacity={0.7}
        >
          <Ionicons name="bulb-outline" size={16} color={iconColor} style={styles.stepIcon} />
          <Text style={styles.stepText}>思维链</Text>
          <Chevron size={16} color={iconColor} style={styles.reasoningChevron} />
        </TouchableOpacity>
      )}
      {isExpanded ? renderBody() : null}
    </>
  );
}

function ActionGroupProcessCard({
  group,
  onTurnLongPress,
  onNestedScrollActiveChange,
}: ActionGroupProcessCardProps) {
  const runId = !group.isRunning && group.runKey?.startsWith('run:') ? group.runKey.slice(4) : null;
  const onHeaderLongPress = runId && onTurnLongPress
    ? ({ nativeEvent }: GestureResponderEvent) => onTurnLongPress(runId, { x: nativeEvent.pageX, y: nativeEvent.pageY })
    : undefined;
  const theme = useTheme();
  const interactionProfile = getChatInteractionProfile(theme);
  const styles = useMemo(() => createMessageBubbleStyles(theme), [theme]);
  const actionStyles = useMemo(() => createActionGroupStyles(theme), [theme]);
  const reasoningMarkdownStyles = useMemo(
    () => createMarkdownStylePreset('reasoning', theme, styles, false),
    [styles, theme]
  );
  const reasoningPlainTextStyle = useMemo(() => [styles.reasoningText, COMMON_PLAIN_TEXT_STYLE], [styles]);
  const { getMappingKey } = useMappingHelper();
  const [isExpanded, handleToggle] = useReasoningExpansion(group.key);
  const [bodyHeight, setBodyHeight] = useRecyclingState(0, [group.key]);
  const [contentHeight, setContentHeight] = useRecyclingState(0, [group.key]);
  const isScrollable = isExpanded && bodyHeight > 0 && contentHeight > bodyHeight + 8;
  const isOfficialReplica = interactionProfile.reasoningSurface === 'official-replica'
    && interactionProfile.toolStatusSurface === 'official-replica';
  const activity = group.activityLifecycle;
  const terminalCode = activity?.terminalCode;
  const title = activity
    ? `${activity.triggerReason === 'longing' ? '思念唤醒' : activity.triggerReason === 'self_wake' ? '自主醒来' : '日程唤醒'} · ${activity.finished
      ? terminalCode === 'COMPLETED' ? activity.responded ? '已执行' : '未执行' : terminalCode === 'CANCELLED_BY_USER' ? '已取消'
        : terminalCode === 'INTERRUPTED' ? '执行因故障中断' : '执行失误'
      : activity.responded ? 'AI 已响应，正在处理…' : '等待 AI 响应…'}`
    : group.isRunning ? '行动步骤 · 正在处理…' : '行动步骤';

  const handleBodyLayout = useCallback((event: LayoutChangeEvent) => {
    setBodyHeight(event.nativeEvent.layout.height);
  }, [setBodyHeight]);

  const handleContentSizeChange = useCallback((_width: number, height: number) => {
    setContentHeight(height);
  }, [setContentHeight]);

  const visibleChildren = isExpanded && !isOfficialReplica
    ? group.children.filter((message) => message.senderType !== 'reasoning' || message.text.trim())
    : group.children;
  const childrenContent = isExpanded ? visibleChildren.map((message, index) => {
    const renderKey = getAgentTimelineRenderKey(message);
    const metadata = parseMessageMetadata(message);
    const isReasoning = message.senderType === 'reasoning';
    const blockedVoice = metadata?.blockedScheduleMessage && getMessageVoice(message);
    const blockedSticker = metadata?.blockedScheduleMessage && getMessageSticker(message);
    const renderBody = () => (
      <BubbleTextContent
        selectable={isReasoning}
        hasTextContent={Boolean(message.text.trim())}
        text={message.text}
        markdownStyles={reasoningMarkdownStyles}
        plainTextStyle={reasoningPlainTextStyle}
        paragraphSpacing={isOfficialReplica ? MOON_KIMI_AI_PARAGRAPH_SPACING : null}
        streamingReasoning={isReasoning && isReasoningInProgress(message.status)}
      />
    );
    return (
      <View
        key={getMappingKey(renderKey, index)}
        style={index > 0 ? actionStyles.childWithDivider : actionStyles.child}
      >
        {isToolStatusMessageMetadata(metadata) ? (
          <View style={actionStyles.stepRow}>
            <Ionicons
              name={metadata.status === 'failed' ? 'alert-circle-outline' : 'construct-outline'}
              size={16}
              color={theme.colors.icon.secondary}
              style={actionStyles.stepIcon}
            />
            <Text style={actionStyles.stepText}>{metadata.displayText}</Text>
          </View>
        ) : metadata?.blockedScheduleMessage ? (
          <ActionGroupDisclosure
            stepKey={renderKey}
            styles={actionStyles}
            iconColor={theme.colors.icon.secondary}
            blockedMessage
            renderBody={() => blockedVoice ? (
              <VoiceMessageCard playbackTarget={{ kind: 'message', id: message.id, isIncoming: false }}
                voice={blockedVoice} transcript={message.text} isTranscriptExpanded isMe={false} />
            ) : blockedSticker ? <StickerMessageCard sticker={blockedSticker} /> : renderBody()}
          />
        ) : isReasoning && !isOfficialReplica ? (
          <ActionGroupDisclosure
            stepKey={renderKey}
            styles={actionStyles}
            iconColor={theme.colors.icon.secondary}
            renderBody={renderBody}
          />
        ) : renderBody()}
      </View>
    );
  }) : null;

  if (isOfficialReplica) {
    return (
      <View style={actionStyles.container}>
        <View style={[styles.bubbleWrapper, styles.aiBubbleWrapper, actionStyles.officialWrapper]}>
          <OfficialReplicaProcessCard
            title={title}
            iconName="list-outline"
            theme={theme}
            styles={styles}
            collapsible
            expanded={isExpanded}
            onToggle={handleToggle}
              onHeaderLongPress={onHeaderLongPress}
            scrollable={isScrollable}
            showsVerticalScrollIndicator={isScrollable}
            onBodyLayout={handleBodyLayout}
            onContentSizeChange={handleContentSizeChange}
            onNestedScrollActiveChange={onNestedScrollActiveChange}
          >
            {childrenContent}
          </OfficialReplicaProcessCard>
        </View>
      </View>
    );
  }

  return (
    <View style={actionStyles.container}>
      <View style={[styles.bubbleWrapper, styles.aiBubbleWrapper, actionStyles.defaultCard]}>
        <TouchableOpacity
          style={actionStyles.defaultHeader}
          accessibilityRole="button"
          accessibilityLabel={title}
          accessibilityState={{ expanded: isExpanded }}
          onPress={handleToggle}
          onLongPress={onHeaderLongPress}
          activeOpacity={0.7}
        >
          <Text style={actionStyles.defaultChevron}>{isExpanded ? '⌄' : '›'}</Text>
          <Text style={actionStyles.defaultLabel}>{title}</Text>
        </TouchableOpacity>
        {isExpanded ? (
          <View style={actionStyles.defaultBody} onLayout={handleBodyLayout}>
            {childrenContent}
          </View>
        ) : null}
      </View>
    </View>
  );
}

export default memo(ActionGroupProcessCard);
