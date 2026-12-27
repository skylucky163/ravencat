/** Moments V2 表结构、索引与数据保留迁移。 */

import type { DatabaseWriteExecutor } from '../runtime';

/**
 * 朋友圈 V2 只承认稳定作者身份：
 *
 * - `author_type='user'` 时 `author_id` 是本机用户 `SELF_USER_PROFILE_ID`；
 * - `author_type='ai'` 时 `author_id` 是 assistant 的不可变 `agentId`。
 *
 * `author_name_snapshot` 只在作者已删除时兜底历史展示，不参与身份、权限与唯一性；
 * 正常展示由 `author_type + author_id` 解析当前名称与头像。
 *
 * `avatar` / `user_name` / `is_ai` / `agent_id` 等 V1 列不再存在：它们表达的是
 * 名称式身份与快照式头像，V2 不保留这套模型。
 *
 * `location_label` 只是用户手填的显示地点文本（nullable），不是定位事实：不含坐标、
 * 不含 provider place id、不回填历史 Moment。编辑与正文、图片、可见范围一起原子提交。
 */
export const MOMENTS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS moments (
    id TEXT PRIMARY KEY,
    author_type TEXT NOT NULL CHECK (author_type IN ('user', 'ai')),
    author_id TEXT NOT NULL,
    author_name_snapshot TEXT NOT NULL,
    content TEXT NOT NULL,
    location_label TEXT,
    audience_mode TEXT NOT NULL DEFAULT 'all' CHECK (audience_mode IN ('all', 'selected', 'all_except')),
    created_at TEXT NOT NULL,
    edited_at TEXT,
    edit_revision INTEGER NOT NULL DEFAULT 0
  );
`;

/**
 * selected audience 的 allow list / all_except 的 deny list；`all` 时本表必须为空。
 *
 * `viewer_agent_id` 引用 `ai_assistants.agent_id`：被删除的 AI 不可能再成为 viewer，
 * 因此 audience 行随 AI 删除级联清理。用户永远不进这张表——用户可见性不通过 ACL 表达。
 */
export const MOMENT_AUDIENCE_AI_SCHEMA = `
  CREATE TABLE IF NOT EXISTS moment_audience_ai (
    moment_id TEXT NOT NULL,
    viewer_agent_id TEXT NOT NULL,
    PRIMARY KEY (moment_id, viewer_agent_id),
    FOREIGN KEY (moment_id) REFERENCES moments(id) ON DELETE CASCADE,
    FOREIGN KEY (viewer_agent_id) REFERENCES ai_assistants(agent_id) ON DELETE CASCADE
  );
`;

/**
 * 评论与回复统一使用稳定作者身份；评论不拥有独立 ACL，永远继承所属 Moment 可见性。
 *
 * `parent_comment_id` 删除行为固定为 SET NULL：父评论被删除后回复保留为顶层评论，
 * 直接 parent 关系随之丢失（本阶段不引入 tombstone）。
 */
export const MOMENT_COMMENTS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS moment_comments (
    id TEXT PRIMARY KEY,
    moment_id TEXT NOT NULL,
    author_type TEXT NOT NULL CHECK (author_type IN ('user', 'ai')),
    author_id TEXT NOT NULL,
    author_name_snapshot TEXT NOT NULL,
    parent_comment_id TEXT,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (moment_id) REFERENCES moments(id) ON DELETE CASCADE,
    FOREIGN KEY (parent_comment_id) REFERENCES moment_comments(id) ON DELETE SET NULL
  );
`;

/**
 * 点赞事实即真值：不再有 `has_liked` 之类的聚合状态表。
 *
 * 唯一性建立在稳定 actor identity 上，改名不会让同一 actor 重复点赞。
 * `(moment_id, actor_type, actor_id)` 既是自然主键，也直接覆盖按 Moment 查点赞的访问路径。
 */
export const MOMENT_LIKES_SCHEMA = `
  CREATE TABLE IF NOT EXISTS moment_likes (
    moment_id TEXT NOT NULL,
    actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'ai')),
    actor_id TEXT NOT NULL,
    actor_name_snapshot TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (moment_id, actor_type, actor_id),
    FOREIGN KEY (moment_id) REFERENCES moments(id) ON DELETE CASCADE
  );
`;

/** Social Inbox 与源事实同属 Moments；只引用源 Moment/comment，不硬绑 assistant 生命周期。 */
export const MOMENT_SOCIAL_INBOX_DELIVERIES_SCHEMA = `
  CREATE TABLE IF NOT EXISTS moment_social_inbox_deliveries (
    delivery_seq INTEGER PRIMARY KEY AUTOINCREMENT,
    delivery_id TEXT NOT NULL UNIQUE,
    -- NULL 为本机用户，用户提醒只保留到打开消息页。
    recipient_agent_id TEXT,
    event_type TEXT NOT NULL CHECK (event_type IN (
      'moment_published',
      'comment_on_your_moment',
      'like_on_your_moment',
      'reply_to_your_comment',
      'mentioned_in_comment'
    )),
    source_moment_id TEXT NOT NULL,
    source_comment_id TEXT,
    target_comment_id TEXT,
    actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'ai')),
    actor_id TEXT NOT NULL,
    actor_name_snapshot TEXT NOT NULL,
    created_at TEXT NOT NULL,
    read_at TEXT,
    mention_state TEXT CHECK (mention_state IN ('pending', 'running', 'failed')),
    mention_attempt INTEGER NOT NULL DEFAULT 0,
    mention_expires_at INTEGER,
    FOREIGN KEY (source_moment_id) REFERENCES moments(id) ON DELETE CASCADE,
    FOREIGN KEY (source_comment_id) REFERENCES moment_comments(id) ON DELETE CASCADE,
    FOREIGN KEY (target_comment_id) REFERENCES moment_comments(id) ON DELETE CASCADE
  );
`;

/** Moment 正文图片引用与当前持久语义快照；删除 Moment 只级联删除引用，不删除 MediaAsset。 */
export const MOMENT_MEDIA_SCHEMA = `
  CREATE TABLE IF NOT EXISTS moment_media (
    id TEXT PRIMARY KEY,
    moment_id TEXT NOT NULL,
    media_asset_id TEXT NOT NULL,
    sort_order INTEGER NOT NULL CHECK (sort_order >= 0),
    analysis_status TEXT NOT NULL CHECK (analysis_status IN ('pending', 'completed', 'failed')),
    analysis_text TEXT,
    analysis_source TEXT CHECK (analysis_source IS NULL OR analysis_source IN ('model', 'user')),
    analysis_model_config_id TEXT,
    analyzed_at TEXT,
    analysis_error_code TEXT,
    analysis_error_message TEXT,
    analysis_revision INTEGER NOT NULL DEFAULT 0 CHECK (analysis_revision >= 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (moment_id) REFERENCES moments(id) ON DELETE CASCADE,
    FOREIGN KEY (media_asset_id) REFERENCES media_assets(id)
  );
`;

/** Moments 自有设置只保存辅助模型引用，不复制模型连接配置。 */
export const MOMENT_SETTINGS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS moment_settings (
    id TEXT PRIMARY KEY,
    image_analysis_model_config_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`;

export const MOMENT_MEDIA_INDEXES = [
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_moment_media_moment_sort
     ON moment_media(moment_id, sort_order);`,
  `CREATE INDEX IF NOT EXISTS idx_moment_media_asset
     ON moment_media(media_asset_id);`,
] as const;

export const MOMENTS_CREATED_AT_INDEX =
  `CREATE INDEX IF NOT EXISTS idx_moments_created_at ON moments(created_at DESC);`;

/**
 * Timeline keyset 分页的排序索引。
 *
 * `created_at` 单独并不唯一（同一毫秒可以发布多条），因此分页排序必须收敛为
 * `(created_at DESC, id DESC)` 这一组全序，索引也必须与排序完全一致。
 */
export const MOMENTS_CREATED_ID_INDEX =
  `CREATE INDEX IF NOT EXISTS idx_moments_created_id ON moments(created_at DESC, id DESC);`;

export const MOMENT_AUDIENCE_AI_VIEWER_INDEX =
  `CREATE INDEX IF NOT EXISTS idx_moment_audience_ai_viewer ON moment_audience_ai(viewer_agent_id, moment_id);`;

export const MOMENT_COMMENTS_MOMENT_CREATED_INDEX =
  `CREATE INDEX IF NOT EXISTS idx_moment_comments_moment_created ON moment_comments(moment_id, created_at);`;

export const MOMENT_COMMENTS_PARENT_INDEX =
  `CREATE INDEX IF NOT EXISTS idx_moment_comments_parent ON moment_comments(parent_comment_id);`;

export const MOMENT_SOCIAL_INBOX_INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_moment_social_inbox_recipient_unread_seq
     ON moment_social_inbox_deliveries(recipient_agent_id, delivery_seq)
     WHERE read_at IS NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_moment_social_inbox_recipient_moment_unread_seq
     ON moment_social_inbox_deliveries(recipient_agent_id, source_moment_id, delivery_seq)
     WHERE read_at IS NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_moment_social_inbox_source_comment
     ON moment_social_inbox_deliveries(source_comment_id);`,
  `CREATE INDEX IF NOT EXISTS idx_moment_social_inbox_target_comment
     ON moment_social_inbox_deliveries(target_comment_id);`,
  `CREATE INDEX IF NOT EXISTS idx_moment_social_inbox_unread_like_revoke
     ON moment_social_inbox_deliveries(source_moment_id, actor_type, actor_id)
     WHERE event_type = 'like_on_your_moment' AND read_at IS NULL;`,
] as const;

/** 识别失败原因与状态一同保留；旧记录没有可恢复的接口原因，保持 NULL。 */
export async function migrateMomentAnalysisErrorMessage(db: DatabaseWriteExecutor): Promise<void> {
  const columns = await db.getAllAsync<{ name: string }>("PRAGMA table_info('moment_media')");
  if (!columns.some(column => column.name === 'analysis_error_message')) {
    await db.execAsync('ALTER TABLE moment_media ADD COLUMN analysis_error_message TEXT;');
  }
}

/** 保留既有 AI 未读和顺序，不为升级前的历史互动补发用户提醒。 */
export async function migrateMomentInbox(db: DatabaseWriteExecutor) {
  const columns = 'delivery_seq, delivery_id, recipient_agent_id, event_type, source_moment_id, source_comment_id, target_comment_id, actor_type, actor_id, actor_name_snapshot, created_at, read_at';
  await db.execAsync(`ALTER TABLE moment_social_inbox_deliveries RENAME TO previous_moment_inbox;
    ${MOMENT_SOCIAL_INBOX_DELIVERIES_SCHEMA}
    INSERT INTO moment_social_inbox_deliveries (${columns}) SELECT ${columns} FROM previous_moment_inbox;
    DROP TABLE previous_moment_inbox;`);
}
