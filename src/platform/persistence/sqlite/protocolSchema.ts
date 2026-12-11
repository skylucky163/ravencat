/** 协议空间只保存用户与 AI 可编辑的常驻提示词，不再保存优先级和有效期。 */

export const PROTOCOL_SCHEMA = `
  CREATE TABLE IF NOT EXISTS protocols (
    id TEXT PRIMARY KEY,
    ai_assistant_id TEXT NOT NULL,
    content TEXT NOT NULL,
    summary TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (ai_assistant_id) REFERENCES ai_assistants(id) ON DELETE CASCADE
  );
`;
