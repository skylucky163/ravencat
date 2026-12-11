/** 业务选择只保存模型 ID；保留失效引用以展示原因，不因资产删除而自动改选。 */
export const MODEL_SELECTION_SCHEMA = `
CREATE TABLE IF NOT EXISTS memory_model_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1), embedding_model_config_id TEXT,
  embedding_enabled INTEGER NOT NULL DEFAULT 0 CHECK (embedding_enabled IN (0, 1))
);
INSERT OR IGNORE INTO memory_model_settings (id) VALUES (1);
CREATE TABLE IF NOT EXISTS chat_assistant_image_settings (
  assistant_id TEXT PRIMARY KEY REFERENCES ai_assistants(id) ON DELETE CASCADE,
  recognition_model_config_id TEXT
);
CREATE TABLE IF NOT EXISTS speech_recognition_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1), model_config_id TEXT
);
INSERT OR IGNORE INTO speech_recognition_settings (id) VALUES (1);
CREATE TABLE IF NOT EXISTS assistant_voice_settings (
  assistant_id TEXT PRIMARY KEY REFERENCES ai_assistants(id) ON DELETE CASCADE,
  model_config_id TEXT
);
`;
