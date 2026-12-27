import { detachDedicatedModelServices, LEGACY_MODEL_SERVICE_SCHEMA, migrateModelServices, removeRetiredDedicatedServiceCopies } from './modelServiceSchema';
import { migrateModelServiceGroups } from './modelServiceGroupSchema';
/** 当前数据库基线与之后的增量升级；开源前开发库不再重放历史迁移。 */
import type { DatabaseWriteExecutor } from '../runtime';
import { SCHEMAS, INDEXES } from './schema';
import { migrateChatBubbleSkinPresets, migrateChatBubbleSkinOwnership } from './chatBubbleSkinPresetMigration';
import { DEFAULT_RECORDS_SQL } from './defaultRecords';
import { migrateMemoryTriggerGroups, migrateMemoryEmbeddingVectorSnapshot } from './memoryV3Schema';
import { migrateSecondaryChatSummary, migrateFixedChatContext, migrateFixedChatContextTurn, migrateChatSummaryModels, migrateChatSummaryPrimaryLimit, migrateChatSummaryWorkQueue, migrateChatSummaryCallSources } from './chatSummarySchema';
import { migrateStickerOwnership } from './stickerOwnershipMigration';
import { migrateApplicationSettingsTools } from './applicationSettingsMigration';
import { migrateChatTurnObservability } from './chatTurnObservabilitySchema';
import { migrateAssistantNicknameHistory } from './assistantNicknameHistoryMigration';
import { migrateChatTurnPublication, migrateChatTurnDisplayReadState } from './chatTurnPresentationSchema';
import { migrateGroupMembership } from './groupMembershipSchema';
import { migrateMomentAnalysisErrorMessage, migrateMomentInbox } from './momentsSchema';
import { migrateAIScheduleContext, migrateAIScheduleTiming, migrateCompanionNaturalTimeAndSilence } from './ravenCatCompanionSchema';
import { migrateStickerEmbeddingIndexControl, migrateStickerRecognitionPolicy, migrateStickerVectorizationPolicy } from './stickerSchema';
import { migrateChatFavoriteIdentities } from './chatFavoriteSchema';
import { migrateChatCodeLibrary } from './chatCodePreviewSchema';
import { addColumnIfMissing } from './schemaColumnGuard';
import { migrateAssistantMailRecipients } from './mailSchema';

/** 206 将按模型保存的思考协议配置分别归属到服务 Key 和未绑定服务的角色直填连接。 */
export const DATABASE_SCHEMA_VERSION = 206;
/** 114/115 是旧代码里的迁移编号；已发布数据库实际停在 user_version=108。 */
const PUBLIC_RELEASE_VERSION = 108;

/** 当前公开版的关键结构。拒绝旧开发库，避免把不完整库误标为新基线。 */
const PUBLIC_RELEASE_COLUMNS: Record<string, readonly string[]> = {
  ai_assistants: ['agent_id', 'disable_thinking', 'is_host_ai', 'private_context_primary_limit', 'group_context_secondary_limit'],
  sessions: ['ai_assistant_id', 'visible_after_message_id', 'visible_after_at', 'pinned_at'],
  messages: ['turn_run_id', 'turn_item_index', 'voice_played_at'],
  memory_items: ['summary', 'normalized_summary'],
  mcp_server_assistants: ['server_id', 'assistant_id'],
  chat_regeneration_requests: ['session_id', 'source_run_id', 'revision'],
  raven_cat_ai_schedules: ['completion_disposition'],
};

/** 检查当前已发布版本的结构特征，不对旧开发库猜测升级路径。 */
async function assertPublicReleaseSchema(db: DatabaseWriteExecutor): Promise<void> {
  for (const [table, expected] of Object.entries(PUBLIC_RELEASE_COLUMNS)) {
    const columns = await db.getAllAsync<{ name: string }>(`PRAGMA table_info('${table}')`);
    const actual = new Set(columns.map(column => column.name));
    if (expected.some(column => !actual.has(column))) {
      throw new Error('数据库属于不再支持的开发版本，请完全卸载后重新安装；当前公开版的数据无需清除。');
    }
  }
}

/** 旧库只记录配置更新时间，只有正文一致时才能自动迁为全局正文。 */
async function retireGroupAdminSystemPrompt(db: DatabaseWriteExecutor): Promise<void> {
  const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(group_chat_admin_configs)');
  if (!columns.some((column) => column.name === 'system_prompt')) return;
  const promoted = await db.runAsync(
    `INSERT INTO prompt_default_overrides (definition_id, content)
     SELECT 'scenario.group_admin_schedule', MIN(system_prompt)
     FROM group_chat_admin_configs
     WHERE system_prompt IS NOT NULL AND TRIM(system_prompt) != ''
     HAVING COUNT(DISTINCT system_prompt) = 1
     ON CONFLICT(definition_id) DO NOTHING`,
  );
  if (promoted.changes === 0) {
    // 已有全局正文或存在多份不同正文，由用户在编辑页选择是否带入旧内容。
    await db.execAsync(`INSERT INTO prompt_legacy_group_admin_texts (group_id, group_name, content)
      SELECT config.group_id, chats.name, config.system_prompt
      FROM group_chat_admin_configs AS config
      JOIN group_chats AS chats ON chats.id = config.group_id
      WHERE config.system_prompt IS NOT NULL AND TRIM(config.system_prompt) != '';`);
  }
  await db.execAsync('ALTER TABLE group_chat_admin_configs DROP COLUMN system_prompt;');
}

/**
 * 初始化入口持有独占写作用域；此处拥有 schema/default/version 的事务。
 * 无升级时只补默认记录，支持恢复出厂后重建，不再扫描或删除历史业务数据。
 */
export async function runMigrations(db: DatabaseWriteExecutor): Promise<void> {
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  const version = row!.user_version;
  if (version === DATABASE_SCHEMA_VERSION) {
    await db.execAsync('BEGIN IMMEDIATE;');
    try {
      await db.execAsync(DEFAULT_RECORDS_SQL);
      await db.execAsync('COMMIT;');
    } catch (error) {
      await db.execAsync('ROLLBACK;');
      throw error;
    }
    return;
  }
  const incremental = version >= 116 && version < DATABASE_SCHEMA_VERSION;
  if (version !== 0 && version !== PUBLIC_RELEASE_VERSION && !incremental) {
    throw new Error(`数据库版本 ${version} 不受当前版本支持，请使用匹配的 RavenCat 版本。`);
  }
  const tables = await db.getAllAsync<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'android_metadata'",
  );
  const fresh = tables.length === 0;
  if (!fresh && !incremental) {
    // 在任何 DDL/default 写入之前检查；失败不修改旧库。
    await assertPublicReleaseSchema(db);
    const retiredTables = new Set(['raven_cat_self_wakes', 'capability_bindings', 'assistant_capability_bindings', 'memory_entries']);
    if (tables.some(table => retiredTables.has(table.name))) {
      throw new Error('数据库仍包含旧开发结构，请完全卸载后重新安装。');
    }
  }

  await db.execAsync('BEGIN IMMEDIATE;');
  try {
    if (!fresh && version < 117) await migrateMemoryTriggerGroups(db);
    if (!fresh && version < 118) await migrateSecondaryChatSummary(db);
    if (!fresh && version === 118) await migrateFixedChatContext(db);
    if (!fresh && version < 120) await migrateStickerOwnership(db);
    if (!fresh && version < 122) {
      await addColumnIfMissing(db, 'ai_assistants', 'show_token_usage', 'INTEGER NOT NULL DEFAULT 1');
    }
    if (!fresh && version < 125) {
      await addColumnIfMissing(db, 'ai_assistants', 'nickname', 'TEXT');
    }
    if (!fresh && version < 126) await migrateChatSummaryModels(db);
    if (!fresh && version < 196) await migrateChatSummaryCallSources(db);
    // 工具包展开只存在于单次 Agent Run，旧持久状态退役为普通删除。
    if (!fresh && version < 195) await db.execAsync('DROP TABLE IF EXISTS chat_tool_package_exposure;');
    for (const [name, sql] of Object.entries(SCHEMAS)) {
      await db.execAsync(name === 'modelServices' && !fresh && version < 176 ? LEGACY_MODEL_SERVICE_SCHEMA : sql);
    }
    if (!fresh && version < 194) await migrateMomentInbox(db);
    if (!fresh && version < 175) {
      await addColumnIfMissing(db, 'moments', 'edited_at', 'TEXT');
      await addColumnIfMissing(db, 'moments', 'edit_revision', 'INTEGER NOT NULL DEFAULT 0');
    }
    if (!fresh && version < 174) await migrateChatCodeLibrary(db, version);
    if (!fresh && version < 169) await migrateChatFavoriteIdentities(db);
    if (!fresh && version < 162) await migrateStickerEmbeddingIndexControl(db);
    if (!fresh && version < 163) await migrateStickerRecognitionPolicy(db);
    if (!fresh && version < 198) await migrateStickerVectorizationPolicy(db);
    if (!fresh && version < 164) await migrateMemoryEmbeddingVectorSnapshot(db);
    if (!fresh && version < 154) await migrateChatBubbleSkinPresets(db, version);
    if (!fresh && version === 154) await migrateChatBubbleSkinOwnership(db);
    if (!fresh && version < 156) await db.execAsync(`UPDATE chat_bubble_presets
      SET config_json = json_set(config_json, '$.textColor', CASE role WHEN 'user' THEN '#FFFFFF' ELSE '#1C1C1E' END)
      WHERE json_extract(config_json, '$.textColor') IS NULL;`);
    if (!fresh && version < 148) await migrateChatTurnDisplayReadState(db);
    if (!fresh) await migrateChatTurnObservability(db);
    if (!fresh) await migrateChatTurnPublication(db);
    if (!fresh && version < 135) await migrateAssistantNicknameHistory(db, version);
    if (!fresh && version < 136) {
      await addColumnIfMissing(db, 'raven_cat_ai_schedules', 'system_calendar', 'INTEGER NOT NULL DEFAULT 0 CHECK (system_calendar IN (0, 1))');
    }
    if (!fresh && version < 138) await migrateChatSummaryPrimaryLimit(db);
    if (!fresh && version < 139) {
      await addColumnIfMissing(db, 'ai_assistants', 'show_action_steps', 'INTEGER NOT NULL DEFAULT 1');
    }
    if (!fresh && version < 140) {
      await addColumnIfMissing(db, 'ai_assistants', 'streaming_reply', 'INTEGER CHECK (streaming_reply IN (0, 1))');
    }
    if (!fresh && version < 141) await migrateGroupMembership(db);
    if (!fresh && version < 187) await migrateAssistantMailRecipients(db);
    for (const sql of Object.values(INDEXES)) await db.execAsync(sql);
    if (!fresh && version < 142) await migrateChatSummaryWorkQueue(db);
    if (!fresh && version < 145) await migrateMomentAnalysisErrorMessage(db);
    if (!fresh && version < 149) await migrateAIScheduleContext(db);
    if (!fresh && version < 150) {
      await addColumnIfMissing(db, 'web_search_settings', 'connection_mode', "TEXT NOT NULL DEFAULT 'direct' CHECK (connection_mode IN ('direct', 'system'))");
    }
    if (!fresh && version < 152) {
      const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(memory_model_settings)');
      const alreadyPresent = columns.some((column) => column.name === 'embedding_enabled');
      await addColumnIfMissing(db, 'memory_model_settings', 'embedding_enabled', 'INTEGER NOT NULL DEFAULT 0 CHECK (embedding_enabled IN (0, 1))');
      if (!alreadyPresent) {
        // 已有安装按原实际选择保留启用状态，新安装默认关闭。
        await db.execAsync('UPDATE memory_model_settings SET embedding_enabled = CASE WHEN embedding_model_config_id IS NULL THEN 0 ELSE 1 END;');
      }
    }
    if (!fresh && version < 157) await migrateModelServices(db);
    if (!fresh && version < 158) await detachDedicatedModelServices(db);
    if (!fresh && version < 159) await removeRetiredDedicatedServiceCopies(db);
    if (!fresh && version < 167) {
      const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(auxiliary_model_configs)');
      if (columns.some(column => column.name === 'enabled')) {
        // 只退役旧启停字段；其他资产字段与服务引用保持不变。
        await db.execAsync(`DROP INDEX IF EXISTS idx_auxiliary_model_configs_enabled;
          ALTER TABLE auxiliary_model_configs DROP COLUMN enabled;`);
      }
    }
    if (!fresh && version < 160) {
      // 旧版本可能因模型切换排入整库任务；升级只保留数据，不继续执行这份隐含授权。
      await db.execAsync(`UPDATE memory_item_embeddings SET
        status = CASE WHEN status IN ('pending','stale','retry_wait') THEN 'not_requested' ELSE status END,
        claim_id = NULL, claim_expires_at = NULL;
        UPDATE sticker_embedding_index_control SET
          published_model_id = (SELECT embedding_model_config_id FROM sticker_system_config WHERE id = 'global'),
          published_model_updated_at = (SELECT m.updated_at FROM auxiliary_model_configs m
            JOIN sticker_system_config c ON c.embedding_model_config_id = m.id WHERE c.id = 'global')
        WHERE id = 1 AND EXISTS (SELECT 1 FROM stickers WHERE owner_assistant_id IS NULL AND annotation_status = 'ready')
          AND EXISTS (SELECT 1 FROM auxiliary_model_configs m JOIN sticker_system_config c ON c.embedding_model_config_id = m.id
            WHERE c.id = 'global' AND m.capability_kind = 'embedding' AND NOT EXISTS (
              SELECT 1 FROM stickers s LEFT JOIN sticker_embeddings e ON e.sticker_id = s.id
                AND e.model_config_id = m.id AND e.model_config_updated_at = m.updated_at AND e.semantic_revision = s.semantic_revision
              WHERE s.owner_assistant_id IS NULL AND s.annotation_status = 'ready' AND e.sticker_id IS NULL));`);
    }
    if (!fresh) await migrateApplicationSettingsTools(db);
    if (!fresh && version < 170) await migrateAIScheduleTiming(db);
    if (!fresh && version < 197) await migrateCompanionNaturalTimeAndSilence(db);
    if (!fresh && version !== 116 && version !== 117 && version !== 118 && version !== 119 && version !== 120 && version !== 121 && version !== 122 && version !== 123 && version !== 124 && version !== 125 && version !== 126 && version !== 127 && version !== 128 && version !== 129 && version !== 130 && version !== 131 && version !== 132 && version !== 133 && version !== 134 && version !== 135 && version !== 136 && version !== 137 && version !== 138 && version !== 139 && version !== 140 && version !== 141 && version !== 142 && version !== 143 && version !== 144 && version !== 145 && version !== 146 && version !== 147 && version !== 148 && version !== 149 && version !== 150 && version !== 151 && version !== 152 && version !== 153 && version !== 154 && version !== 155 && version !== 156 && version !== 157 && version !== 158 && version !== 159 && version !== 160 && version !== 161 && version !== 162 && version !== 163 && version !== 164 && version !== 165 && version !== 166 && version !== 167 && version !== 168 && version !== 169 && version !== 170 && version !== 171 && version !== 172 && version !== 173 && version !== 174 && version !== 175 && version !== 176 && version !== 177 && version !== 178 && version !== 179 && version !== 182) {
      // 纳入公开版115的定向修复：只清理无有效主体的 MCP 授权，正常授权原样保留。
      await db.execAsync(`
        DELETE FROM mcp_server_assistants
        WHERE NOT EXISTS (SELECT 1 FROM mcp_servers WHERE id = server_id)
           OR NOT EXISTS (SELECT 1 FROM ai_assistants WHERE id = assistant_id);
        DELETE FROM mcp_tool_grants
        WHERE NOT EXISTS (SELECT 1 FROM mcp_servers WHERE id = server_id);
      `);
    }
    await db.execAsync(DEFAULT_RECORDS_SQL);
    if (!fresh && version < 176) await migrateModelServiceGroups(db);
    if (!fresh && version < 177) await addColumnIfMissing(db, 'ai_assistants', 'deleted_at', 'TEXT');
    if (!fresh && version < 178) {
      await addColumnIfMissing(db, 'ai_assistants', 'reasoning_effort', "TEXT NOT NULL DEFAULT 'auto' CHECK (reasoning_effort IN ('auto','minimal','low','medium','high','xhigh','max'))");
    }
    if (!fresh && version < 179) {
      await addColumnIfMissing(db, 'ai_assistants', 'confirm_sticker_before_sending', 'INTEGER NOT NULL DEFAULT 0 CHECK (confirm_sticker_before_sending IN (0, 1))');
    }
    if (!fresh && version < 180) {
      await addColumnIfMissing(db, 'ai_assistants', 'manual_reply', 'INTEGER NOT NULL DEFAULT 1 CHECK (manual_reply IN (0, 1))');
      await addColumnIfMissing(db, 'conversation_turn_state', 'reply_requested', 'INTEGER NOT NULL DEFAULT 1 CHECK (reply_requested IN (0, 1))');
      await addColumnIfMissing(db, 'conversation_turn_state', 'summon_requested', 'INTEGER NOT NULL DEFAULT 0 CHECK (summon_requested IN (0, 1))');
      await db.execAsync('ALTER TABLE ai_assistants DROP COLUMN confirm_sticker_before_sending;');
    }
    if (!fresh && version < 181) await retireGroupAdminSystemPrompt(db);
    if (!fresh && version < 182) {
      await addColumnIfMissing(db, 'sessions', 'blocked_by_user_at', 'TEXT');
      await addColumnIfMissing(db, 'sessions', 'blocked_by_assistant_at', 'TEXT');
    }
    if (!fresh && version < 184) {
      for (const table of ['ai_assistants', 'auxiliary_model_configs', 'group_chat_admin_configs']) {
        await addColumnIfMissing(db, table, 'max_tokens_field', "TEXT CHECK (max_tokens_field IN ('max_tokens', 'max_completion_tokens'))");
      }
    }
    if (!fresh && version < 186) await migrateFixedChatContextTurn(db);
    if (!fresh && version < 190) await addColumnIfMissing(db, 'messages', 'model_replay_json', 'TEXT');
    if (!fresh && version < 199) {
      await addColumnIfMissing(db, 'ai_assistants', 'gender', "TEXT NOT NULL DEFAULT ''");
      await addColumnIfMissing(db, 'ai_assistants', 'age', "INTEGER CHECK (age IS NULL OR (typeof(age) = 'integer' AND age >= 0))");
      await addColumnIfMissing(db, 'ai_assistants', 'signature', "TEXT NOT NULL DEFAULT ''");
    }
    if (!fresh && version < 200) {
      await addColumnIfMissing(db, 'raven_cat_contact_settings', 'stop_follow_up_on_manual_message',
        'INTEGER NOT NULL DEFAULT 1 CHECK (stop_follow_up_on_manual_message IN (0,1))');
    }
    if (!fresh && version < 201) {
      const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(raven_cat_ai_schedules)');
      if (columns.some(column => column.name === 'next_follow_up_minutes')) {
        await db.execAsync('ALTER TABLE raven_cat_ai_schedules DROP COLUMN next_follow_up_minutes;');
      }
    }
    if (!fresh && version < 202) {
      await addColumnIfMissing(db, 'raven_cat_ai_schedules', 'longing_follow_up',
        'INTEGER NOT NULL DEFAULT 0 CHECK (longing_follow_up IN (0,1))');
      await addColumnIfMissing(db, 'raven_cat_longing_runs', 'follow_up_stopped',
        'INTEGER NOT NULL DEFAULT 0 CHECK (follow_up_stopped IN (0,1))');
      // 续轮 ID 由父回合生成，沿已保存的执行关系还原旧思念续轮；普通日程接替后会开启自己的续轮来源。
      await db.execAsync(`WITH RECURSIVE longing_follow_ups(schedule_id, claimed_by_run_id) AS (
        SELECT s.schedule_id, s.claimed_by_run_id FROM raven_cat_longing_runs r JOIN raven_cat_ai_schedules s
          ON s.schedule_id='unanswered:' || r.run_id AND s.trigger_kind='unanswered'
        UNION
        SELECT s.schedule_id, s.claimed_by_run_id FROM longing_follow_ups p JOIN raven_cat_ai_schedules s
          ON s.schedule_id='unanswered:' || p.claimed_by_run_id AND s.trigger_kind='unanswered'
      ) UPDATE raven_cat_ai_schedules SET longing_follow_up=1
      WHERE schedule_id IN (SELECT schedule_id FROM longing_follow_ups);`);
    }
    if (!fresh && version < 191) {
      await addColumnIfMissing(db, 'group_chats', 'streaming_reply', 'INTEGER NOT NULL DEFAULT 0 CHECK (streaming_reply IN (0, 1))');
      await addColumnIfMissing(db, 'group_chats', 'allow_multiple_bubbles', 'INTEGER NOT NULL DEFAULT 1 CHECK (allow_multiple_bubbles IN (0, 1))');
    }
    if (!fresh && version < 203) {
      await addColumnIfMissing(
        db,
        'ai_assistants',
        'thinking_mode',
        "TEXT NOT NULL DEFAULT 'on' CHECK (thinking_mode IN ('default', 'on', 'off'))",
      );
      await db.execAsync(
        "UPDATE ai_assistants SET thinking_mode = CASE WHEN disable_thinking = 1 THEN 'off' ELSE 'on' END;",
      );
    }
    if (!fresh && version < 204) {
      // 旧索引因查询使用 COALESCE(is_read, 0) = 0 无法过滤已读消息，且会干扰规划器选用新的部分索引。
      await db.execAsync('DROP INDEX IF EXISTS idx_messages_unread_lookup;');
    }
    if (!fresh && version < 205) {
      // 旧版本撤销重写未同步清理未绑定展示项，升级时一次性清掉非开放终态重写回合的孤儿残片。
      await db.execAsync(`DELETE FROM chat_turn_display_items
        WHERE message_id IS NULL AND run_id IN (
          SELECT p.run_id FROM chat_turn_presentations p
          JOIN conversation_turn_runs r ON r.run_id = p.run_id
          WHERE p.state <> 'open' AND r.kind = 'regenerate' AND r.status IN ('failed', 'cancelled', 'superseded')
        );`);
    }
    if (!fresh && version < 206) {
      await addColumnIfMissing(db, 'model_service_configs', 'thinking_policies_json', 'TEXT');
      await addColumnIfMissing(db, 'ai_assistants', 'thinking_policies_json', 'TEXT');
    }
    await db.execAsync(`PRAGMA user_version = ${DATABASE_SCHEMA_VERSION};`);
    await db.execAsync('COMMIT;');
  } catch (error) {
    await db.execAsync('ROLLBACK;');
    throw error;
  }
}
