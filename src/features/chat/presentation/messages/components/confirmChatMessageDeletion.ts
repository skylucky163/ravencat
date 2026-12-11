import { showAppDialog } from '@shared/ui';
import { deleteChatMessage } from '../../../messages/application/DeleteChatMessage';
import { deleteChatReplyTurn } from '../../../messages/application/DeleteChatSelection';

function confirmDeletion(title: string, message: string, remove: () => Promise<readonly number[]>, onDeleted: (ids: readonly number[]) => void) {
  showAppDialog({
    title,
    message,
    buttons: [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: async () => {
          try {
            onDeleted(await remove());
          } catch (error) {
            showAppDialog({ title: '删除失败', message: error instanceof Error ? error.message : '删除消息失败', tone: 'error' });
          }
        },
      },
    ],
  });
}

export function confirmChatMessageDeletion(messageId: number, onDeleted: (ids: readonly number[]) => void) {
  confirmDeletion('删除消息', '确定要删除这条消息吗？删除后无法恢复。', () => deleteChatMessage(messageId), onDeleted);
}

export function confirmChatReplyTurnDeletion(sessionId: string, runId: string, onDeleted: (ids: readonly number[]) => void) {
  confirmDeletion('删除整轮回复', '将删除这轮的消息、行动步骤及历史版本，删除后无法恢复。',
    () => deleteChatReplyTurn(sessionId, runId), onDeleted);
}
