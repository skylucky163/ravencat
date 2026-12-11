import { addColumnIfMissing, type ColumnGuardExecutor } from './schemaColumnGuard';

const ASSISTANT_MAIL_COLUMNS = {
  sender_agent_id: 'TEXT',
  recipient_assistant_id: 'TEXT',
  recipient_agent_id: 'TEXT',
  recipient_assistant_name: 'TEXT',
} as const;

export const MAIL_MESSAGES_SCHEMA = `
  CREATE TABLE IF NOT EXISTS mail_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id TEXT NOT NULL,
    assistant_id TEXT NOT NULL,
    assistant_name TEXT NOT NULL,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    direction TEXT NOT NULL CHECK (direction IN ('to_assistant', 'from_assistant')),
    transport TEXT NOT NULL CHECK (transport = 'in_app'),
    created_at TEXT NOT NULL,
    read_at TEXT,
    reply_to_id INTEGER UNIQUE REFERENCES mail_messages(id),
    reply_state TEXT CHECK (reply_state IN ('queued', 'running', 'replied', 'failed')),
    reply_attempt INTEGER NOT NULL DEFAULT 0,
    reply_expires_at TEXT,
    reply_error TEXT,
    tool_operation_id TEXT UNIQUE,
    ${Object.entries(ASSISTANT_MAIL_COLUMNS).map(([name, definition]) => `${name} ${definition}`).join(',\n    ')}
  );
`;

export const MAIL_MESSAGES_THREAD_INDEX = `
  CREATE INDEX IF NOT EXISTS idx_mail_messages_thread ON mail_messages(thread_id, id);
`;

export const MAIL_MESSAGES_PARTICIPANT_INDEXES = `
  CREATE INDEX IF NOT EXISTS idx_mail_messages_assistant ON mail_messages(assistant_id, id);
  CREATE INDEX IF NOT EXISTS idx_mail_messages_recipient ON mail_messages(recipient_assistant_id, id);
`;

export const MAIL_PENDING_DELIVERIES_SCHEMA = `
  CREATE TABLE IF NOT EXISTS mail_pending_deliveries (
    id INTEGER PRIMARY KEY,
    thread_id TEXT NOT NULL,
    assistant_id TEXT NOT NULL,
    assistant_name TEXT NOT NULL,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    deliver_at INTEGER NOT NULL,
    reply_to_id INTEGER UNIQUE REFERENCES mail_messages(id) ON DELETE CASCADE,
    tool_operation_id TEXT UNIQUE,
    sender_agent_id TEXT,
    recipient_assistant_id TEXT,
    recipient_agent_id TEXT,
    recipient_assistant_name TEXT
  );
`;

export const MAIL_PENDING_DELIVERIES_INDEX = `
  CREATE INDEX IF NOT EXISTS idx_mail_pending_deliveries_due ON mail_pending_deliveries(deliver_at, id);
`;

export async function migrateAssistantMailRecipients(db: ColumnGuardExecutor): Promise<void> {
  for (const [name, definition] of Object.entries(ASSISTANT_MAIL_COLUMNS)) {
    await addColumnIfMissing(db, 'mail_messages', name, definition);
  }
}
