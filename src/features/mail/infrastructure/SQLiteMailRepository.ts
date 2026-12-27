import { databaseCoordinator } from '@platform/persistence';
import { ASSISTANT_MAIL_PAGE_SIZE, type AssistantMailSummary, type MailMessage, type MailPreview, type MailReplyAttempt, type MailThreadMessage } from '../domain/Mail';
import type { MailRepository } from '../domain/MailRepository';

const task = (operation: string) => ({ name: `mail.${operation}`, feature: 'mail', priority: 'interactive' as const });
const executor = (operation: string) => databaseCoordinator.openTaskExecutor(task(operation));
const assistantMailFields = `id, thread_id AS threadId, assistant_id AS assistantId, assistant_name AS assistantName,
  subject, direction, created_at AS createdAt`;
const assistantSearchFields = `${assistantMailFields}, sender_agent_id AS senderAgentId, recipient_assistant_id AS recipientId,
  recipient_agent_id AS recipientAgentId, recipient_assistant_name AS recipientName`;
const assistantMailbox = '(assistant_id = ? OR recipient_assistant_id = ?)';
const userMailbox = 'recipient_assistant_id IS NULL';
const messageFields = `${assistantMailFields}, body, transport, read_at AS readAt`;
const storedMessage = `${messageFields}, reply_state AS replyState, reply_error AS replyError`;
const visibleMessage = `${messageFields},
  CASE WHEN reply_state IN ('queued', 'running') AND reply_expires_at <= ? THEN 'failed' ELSE reply_state END AS replyState,
  CASE WHEN reply_state IN ('queued', 'running') AND reply_expires_at <= ? THEN '未收到 AI 回信，可重试' ELSE reply_error END AS replyError`;
const deliveryEnvelope = `thread_id, assistant_id, assistant_name, subject, body`;
const deliveryAddress = `tool_operation_id, sender_agent_id, recipient_assistant_id, recipient_agent_id, recipient_assistant_name`;

type AssistantMailRow = Omit<AssistantMailSummary, 'assistantRecipient'> & (
  { recipientId: string; recipientAgentId: string; recipientName: string }
  | { recipientId: null; recipientAgentId: null; recipientName: null }
);

function mapAssistantMail<T extends AssistantMailRow>({ recipientId, recipientAgentId, recipientName, ...mail }: T) {
  return { ...mail, assistantRecipient: recipientId === null ? null : { id: recipientId, agentId: recipientAgentId, name: recipientName } };
}

export const sqliteMailRepository: MailRepository = {
  listPreviews: () => executor('list-previews').getAllAsync<MailPreview>(`
    SELECT ${assistantMailFields}, substr(body, 1, 240) AS bodyPreview, read_at AS readAt
    FROM mail_messages WHERE ${userMailbox} ORDER BY id DESC`),

  listThread: (threadId, now) => executor('read-thread').getAllAsync<MailThreadMessage>(`
    SELECT ${visibleMessage}, reply_to_id AS replyToId FROM mail_messages
    WHERE thread_id = ? AND ${userMailbox} ORDER BY id`, [now, now, threadId]),

  searchForAssistant: async (assistantId, { keyword, from, to, beforeId }) => {
    // 用户往来按原 AI 身份读取，AI 之间的信件对实际收发双方可见。
    const conditions = [assistantMailbox];
    const values: (string | number)[] = [assistantId, assistantId];
    if (keyword) {
      conditions.push('(instr(lower(subject), lower(?)) > 0 OR instr(lower(body), lower(?)) > 0)');
      values.push(keyword, keyword);
    }
    if (from !== undefined) {
      conditions.push('created_at >= ?');
      values.push(from);
    }
    if (to !== undefined) {
      conditions.push('created_at <= ?');
      values.push(to);
    }
    if (beforeId !== undefined) {
      conditions.push('id < ?');
      values.push(beforeId);
    }
    const rows = await executor('assistant-search').getAllAsync<AssistantMailRow>(`
      SELECT ${assistantSearchFields} FROM mail_messages
      WHERE ${conditions.join(' AND ')} ORDER BY id DESC LIMIT ?`, [...values, ASSISTANT_MAIL_PAGE_SIZE + 1]);
    return rows.map(mapAssistantMail);
  },

  async listUnreadForAssistant(assistantId, limit) {
    const rows = await executor('assistant-unread').getAllAsync<{ id: number; subject: string; total: number }>(`
      SELECT id, subject, COUNT(*) OVER () AS total FROM mail_messages
      WHERE recipient_assistant_id = ? AND read_at IS NULL ORDER BY id DESC LIMIT ?`, [assistantId, limit]);
    return { total: rows[0]?.total ?? 0, messages: rows.map(({ id, subject }) => ({ id, subject })) };
  },

  readForAssistant: (assistantId, messageId, at) => databaseCoordinator.transaction(task('assistant-read'), async tx => {
    const row = await tx.getFirstAsync<AssistantMailRow & { body: string }>(`
      SELECT ${assistantSearchFields}, body FROM mail_messages WHERE id = ? AND ${assistantMailbox}`,
    [messageId, assistantId, assistantId]);
    // 发件人也能打开原信；收件人的已读状态只由它自己的正文读取更新。
    if (row?.recipientId === assistantId) {
      await tx.runAsync('UPDATE mail_messages SET read_at = ? WHERE id = ? AND read_at IS NULL', [at, messageId]);
    }
    return row && mapAssistantMail(row);
  }),

  async countUnread() {
    const [row] = await executor('count-unread').getAllAsync<{ count: number }>(`
      SELECT COUNT(*) AS count FROM mail_messages WHERE ${userMailbox} AND direction = 'from_assistant' AND read_at IS NULL`);
    return row.count;
  },

  async markRead(messageId, at) {
    const result = await executor('mark-read').runAsync(`
      UPDATE mail_messages SET read_at = ? WHERE id = ? AND ${userMailbox} AND direction = 'from_assistant' AND read_at IS NULL`, [at, messageId]);
    return result.changes > 0;
  },

  sendToAssistants: (letters, expiresAt, existingThread) => databaseCoordinator.transaction(task('send'), async tx => {
    const attempts: MailReplyAttempt[] = [];
    for (const mail of letters) {
      if (existingThread) {
        const thread = await tx.getFirstAsync<{ assistantId: string; subject: string }>(`
          SELECT assistant_id AS assistantId, subject FROM mail_messages
          WHERE thread_id = ? AND ${userMailbox} ORDER BY id LIMIT 1`, [mail.threadId]);
        if (!thread || thread.assistantId !== mail.assistantId || thread.subject !== mail.subject) throw new Error('找不到要回复的邮件主题');
      }
      const result = await tx.runAsync(`
        INSERT INTO mail_messages (thread_id, assistant_id, assistant_name, subject, body,
          direction, transport, created_at, reply_state, reply_attempt, reply_expires_at)
        VALUES (?, ?, ?, ?, ?, 'to_assistant', 'in_app', ?, 'queued', 1, ?)`,
      [mail.threadId, mail.assistantId, mail.assistantName, mail.subject, mail.body, mail.createdAt, expiresAt]);
      attempts.push({ messageId: result.lastInsertRowId, attempt: 1 });
    }
    return attempts;
  }),

  sendFromAssistant: ({ assistantRecipient, ...mail }, operationId, deliverAt, assertCurrent) => databaseCoordinator.transaction(task('assistant-send'), async tx => {
    await assertCurrent?.(tx);
    const pending = await tx.getFirstAsync<{ deliverAt: number }>(`
      SELECT deliver_at AS deliverAt FROM mail_pending_deliveries WHERE tool_operation_id = ?`, [operationId]);
    if (pending) return { status: 'scheduled', deliverAt: pending.deliverAt };
    const envelope = [mail.threadId, mail.assistantId, mail.assistantName, mail.subject, mail.body];
    const address = [operationId, mail.senderAgentId, assistantRecipient?.id ?? null,
      assistantRecipient?.agentId ?? null, assistantRecipient?.name ?? null];
    if (deliverAt !== undefined) {
      const sent = await tx.getFirstAsync('SELECT id FROM mail_messages WHERE tool_operation_id = ?', [operationId]);
      if (sent) return { status: 'sent', added: false };
      await tx.runAsync(`
        INSERT INTO mail_pending_deliveries (${deliveryEnvelope}, deliver_at, ${deliveryAddress})
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [...envelope, deliverAt, ...address]);
      return { status: 'scheduled', deliverAt };
    }
    const result = await tx.runAsync(`
      INSERT INTO mail_messages (${deliveryEnvelope}, direction, transport, created_at, ${deliveryAddress})
      VALUES (?, ?, ?, ?, ?, 'from_assistant', 'in_app', ?, ?, ?, ?, ?, ?)
      ON CONFLICT(tool_operation_id) DO NOTHING`, [...envelope, mail.createdAt, ...address]);
    return { status: 'sent', added: result.changes > 0 };
  }),

  retryReply: (messageId, now, expiresAt) => databaseCoordinator.write(task('retry'), db => db.getFirstAsync<MailReplyAttempt>(`
    UPDATE mail_messages SET reply_state = 'queued', reply_attempt = reply_attempt + 1, reply_expires_at = ?, reply_error = NULL
    WHERE id = ? AND (reply_state = 'failed' OR (reply_state IN ('queued', 'running') AND reply_expires_at <= ?))
    RETURNING id AS messageId, reply_attempt AS attempt`, [expiresAt, messageId, now])),

  claimReply: ({ messageId, attempt }, now) => databaseCoordinator.write(task('claim'), db => db.getFirstAsync<MailMessage>(`
    UPDATE mail_messages SET reply_state = 'running'
    WHERE id = ? AND reply_attempt = ? AND reply_state = 'queued' AND reply_expires_at > ?
    RETURNING ${storedMessage}`, [messageId, attempt, now])),

  readPriorThread: (threadId, beforeId, limit) => executor('read-context').getAllAsync<MailMessage>(`
    SELECT ${storedMessage} FROM (
      SELECT * FROM mail_messages WHERE thread_id = ? AND id < ? ORDER BY id DESC LIMIT ?
    ) ORDER BY id`, [threadId, beforeId, limit]),

  completeReply: ({ messageId, attempt }, body) => databaseCoordinator.transaction(task('complete'), async tx => {
    const now = new Date().toISOString();
    const source = await tx.getFirstAsync<MailMessage>(`
      UPDATE mail_messages SET reply_state = 'replied', reply_expires_at = NULL
      WHERE id = ? AND reply_attempt = ? AND reply_state = 'running' AND reply_expires_at > ?
      RETURNING ${storedMessage}`, [messageId, attempt, now]);
    if (!source) return false;
    await tx.runAsync(`
      INSERT INTO mail_messages (${deliveryEnvelope}, direction, transport, created_at, reply_to_id)
      VALUES (?, ?, ?, ?, ?, 'from_assistant', 'in_app', ?, ?)`,
    [source.threadId, source.assistantId, source.assistantName, source.subject, body, now, source.id]);
    return true;
  }),

  async failReply({ messageId, attempt }, error) {
    const result = await executor('fail').runAsync(`
      UPDATE mail_messages SET reply_state = 'failed', reply_error = ?, reply_expires_at = NULL
      WHERE id = ? AND reply_attempt = ? AND reply_state IN ('queued', 'running')`,
    [error, messageId, attempt]);
    return result.changes > 0;
  },

  async deliverDue(now) {
    // 前台补收先通过索引检查，空队列或未到期时不占用全局写者。
    const due = await databaseCoordinator.read({ ...task('check-due'), priority: 'maintenance' }, db => db.getFirstAsync(
      'SELECT 1 FROM mail_pending_deliveries WHERE deliver_at <= ? LIMIT 1', [now],
    ));
    if (!due) return false;

    return databaseCoordinator.transaction({ ...task('deliver'), priority: 'maintenance' }, async tx => {
      // 正式 ID 在投递时分配，邮件时间沿用队列里原定的送达时刻。
      const delivered = await tx.getAllAsync<{ recipientId: string | null }>(`
        INSERT INTO mail_messages (${deliveryEnvelope}, direction, transport, created_at, reply_to_id, ${deliveryAddress})
        SELECT ${deliveryEnvelope}, 'from_assistant', 'in_app',
          strftime('%Y-%m-%dT%H:%M:%fZ', deliver_at / 1000.0, 'unixepoch'), reply_to_id, ${deliveryAddress}
        FROM mail_pending_deliveries WHERE deliver_at <= ? ORDER BY deliver_at, id
        RETURNING recipient_assistant_id AS recipientId`, [now]);
      await tx.runAsync('DELETE FROM mail_pending_deliveries WHERE deliver_at <= ?', [now]);
      return delivered.some(row => row.recipientId === null);
    });
  },
};
