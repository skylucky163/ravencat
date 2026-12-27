/** 对话设置独立维护页面偏好与聊天背景，目标来自稳定助手 ID。 */
import React from 'react';
import AssistantConversationPage from './AssistantConversationPage';
import ChatSettings from './ChatSettings';

export default function AssistantChatSettingsScreen({ aiId, onBack }: {
  aiId: string; onBack(): void;
}) {
  return <AssistantConversationPage aiId={aiId} title="对话设置" onBack={onBack}>
    {(assistant, conversation) => <ChatSettings key={assistant.id} aiAssistant={assistant}
      chatBackgroundKey={`single:${conversation.id}`} onBack={onBack} />}
  </AssistantConversationPage>;
}
