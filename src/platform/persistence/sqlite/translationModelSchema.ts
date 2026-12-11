/** 聊天翻译只在此保存明确选中的辅助模型 ID。 */
export const TRANSLATION_SELECTION_SCHEMA = `
CREATE TABLE IF NOT EXISTS translation_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1), model_config_id TEXT
);
INSERT OR IGNORE INTO translation_settings (id) VALUES (1);
`;
