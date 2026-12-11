/** id 是角色 ID；保留已有列名让旧备份的媒体清单无需版本分支。角色删除时绑定级联清除。 */
export const CALL_BACKGROUND_SELECTION_SCHEMA = `
  CREATE TABLE IF NOT EXISTS call_background_selection (
    id TEXT PRIMARY KEY NOT NULL REFERENCES ai_assistants(id) ON DELETE CASCADE,
    media_asset_id TEXT,
    revision INTEGER NOT NULL CHECK (revision >= 0)
  );
`;
