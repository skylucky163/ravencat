import type { ChatReplyTarget } from '../../messages/domain/chatMessageMetadata';
import type { prepareChatAttachments } from '../../messages/application/PrepareChatAttachments';

export const REPLY_TO_MESSAGE_TOOL_NAME = 'reply_to_message';
export const QUOTED_REPLY_INTENT = 'ravencat.chat.quoted_reply.v1';

export interface ReplyToMessageIntent {
  discriminator: typeof QUOTED_REPLY_INTENT;
  target: ChatReplyTarget;
  text: string;
  preparedAttachments: Awaited<ReturnType<typeof prepareChatAttachments>>;
}

export function isReplyToMessageIntent(value: unknown): value is ReplyToMessageIntent {
  return (value as ReplyToMessageIntent | null)?.discriminator === QUOTED_REPLY_INTENT;
}
