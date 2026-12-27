import type { DatabaseTransactionExecutor } from '@platform/persistence';
import type { AssistantMailDetail, AssistantMailSearch, AssistantMailSubmission, AssistantMailSummary, AssistantUnreadMailSummary, MailMessage, MailPreview, MailReplyAttempt, MailThreadMessage, NewAssistantMail, NewMail } from './Mail';

export interface MailRepository {
  listPreviews(): Promise<MailPreview[]>;
  listThread(threadId: string, now: string): Promise<MailThreadMessage[]>;
  searchForAssistant(assistantId: string, search: AssistantMailSearch): Promise<AssistantMailSummary[]>;
  listUnreadForAssistant(assistantId: string, limit: number): Promise<AssistantUnreadMailSummary>;
  readForAssistant(assistantId: string, messageId: number, at: string): Promise<AssistantMailDetail | null>;
  countUnread(): Promise<number>;
  markRead(messageId: number, at: string): Promise<boolean>;
  sendToAssistants(letters: readonly NewMail[], expiresAt: string, existingThread: boolean): Promise<MailReplyAttempt[]>;
  sendFromAssistant(mail: NewAssistantMail, operationId: string, deliverAt?: number,
    assertCurrent?: (transaction: DatabaseTransactionExecutor) => Promise<void>): Promise<AssistantMailSubmission>;
  retryReply(messageId: number, now: string, expiresAt: string): Promise<MailReplyAttempt | null>;
  claimReply(attempt: MailReplyAttempt, now: string): Promise<MailMessage | null>;
  readPriorThread(threadId: string, beforeId: number, limit: number): Promise<MailMessage[]>;
  completeReply(attempt: MailReplyAttempt, body: string): Promise<boolean>;
  failReply(attempt: MailReplyAttempt, error: string): Promise<boolean>;
  deliverDue(now: number): Promise<boolean>;
}
