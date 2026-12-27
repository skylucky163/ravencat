/** 新建库、当前公开版升级、数据保留、失败回滚与恢复出厂后的基线验证。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { bootstrapSqlite, createSqliteExecutor, DATABASE_SCHEMA_VERSION, loadSqliteModule } from '../helpers/sqlite-bootstrap-fixture.mjs';
import { loadTypeScriptModule } from '../helpers/load-typescript-module.mjs';
const tables = db => db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(row=>row.name);
// 这里只比较既有业务事实；服务设置默认行与新引用列由服务迁移专项验证。
const data = db => tables(db).filter(name=>!['assistant_nickname_changes','model_service_settings'].includes(name)).map(name=>({name, rows:db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all().map(row=>{
 if(row.service_config_id===null)delete row.service_config_id;
 if(row.edited_at===null)delete row.edited_at;
 if(row.edit_revision===0)delete row.edit_revision;
 if(row.deleted_at===null)delete row.deleted_at;
 if(row.reasoning_effort==='auto')delete row.reasoning_effort;
 // thinking_mode 仅在与旧布尔列投影一致时视为默认冗余；偏离桥接的值仍参与通用对比。
 if(row.thinking_mode!==undefined && row.thinking_mode===(row.disable_thinking===1?'off':'on'))delete row.thinking_mode;
 if(row.manual_reply===1)delete row.manual_reply;
 if(row.reply_requested===1)delete row.reply_requested;
 if(row.summon_requested===0)delete row.summon_requested;
 for(const key of ['recurrence_json','series_id','conversation_id','reply_revision']) if(row[key]===null)delete row[key];
 if(row.trigger_kind==='scheduled')delete row.trigger_kind;
 if(row.follow_up_enabled===0)delete row.follow_up_enabled;
 if(row.stop_follow_up_on_manual_message===1)delete row.stop_follow_up_on_manual_message;
 if(row.follow_up_interval_minutes===10)delete row.follow_up_interval_minutes;
 return row;
})})).filter(table=>table.rows.length>0);
const structure = db => db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all().map(row => row.type !== 'table' ? row : ({
 ...row, sql: undefined,
 columns: db.prepare(`PRAGMA table_info("${row.name}")`).all().map(({cid,...column}) => column).sort((a,b)=>a.name.localeCompare(b.name)),
 foreignKeys: db.prepare(`PRAGMA foreign_key_list("${row.name}")`).all().map(({id,...key})=>key).sort((a,b)=>a.from.localeCompare(b.from)),
}));
function check(db){
 assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
}
const create = () => {const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');return db;};
// 旧版本没有用户备注列与修改历史，升级 fixture 必须还原真实旧结构。
function removeServiceSchema(db) {
 removeScheduleTimingSchema(db);
 for (const table of ['auxiliary_model_configs','ai_assistants','group_chat_admin_configs']) {
  if (db.prepare(`PRAGMA table_info(${table})`).all().some(column => column.name === 'service_config_id')) db.exec(`ALTER TABLE ${table} DROP COLUMN service_config_id`);
 }
 db.exec('DROP TABLE IF EXISTS model_service_configs; DROP TABLE IF EXISTS model_service_settings;');
}
/** 旧版本 fixture 还原真实的单次日程和设置结构，不在产品迁移里兼容伪标版本。 */
function removeScheduleTimingSchema(db) {
 if(db.prepare('PRAGMA table_info(ai_assistants)').all().some(column=>column.name==='reasoning_effort'))db.exec('ALTER TABLE ai_assistants DROP COLUMN reasoning_effort');
 if(db.prepare('PRAGMA table_info(ai_assistants)').all().some(column=>column.name==='deleted_at'))db.exec('ALTER TABLE ai_assistants DROP COLUMN deleted_at');
 if(tables(db).includes('model_service_groups')) {
  // 本夹具没有服务资产；旧版本应使用当时的单连接表，不能只改版本标记。
  assert.equal(db.prepare('SELECT COUNT(*) n FROM model_service_configs').get().n,0);
  db.exec('DROP TABLE model_service_configs; DROP TABLE model_service_groups;');
  db.exec(loadSqliteModule('modelServiceSchema').LEGACY_MODEL_SERVICE_SCHEMA);
 }
 // 旧版本还没有原帖编辑事实；恢复旧结构后再执行真实升级。
 const momentColumns=new Set(db.prepare('PRAGMA table_info(moments)').all().map(row=>row.name));
 for(const column of ['edited_at','edit_revision'])if(momentColumns.has(column))db.exec(`ALTER TABLE moments DROP COLUMN ${column}`);
 db.exec('DROP TABLE IF EXISTS raven_cat_ai_schedule_unanswered; DROP TABLE IF EXISTS raven_cat_ai_schedule_wait;');
 for(const [table,columns] of [
  ['raven_cat_ai_schedules',['recurrence_json','series_id','trigger_kind','conversation_id','reply_revision']],
  ['raven_cat_contact_settings',['follow_up_enabled','follow_up_interval_minutes','stop_follow_up_on_manual_message']],
 ]) {
  const existing=new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row=>row.name));
  for(const column of columns)if(existing.has(column))db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
 }
}
function removeNicknameSchema(db) {
 removeServiceSchema(db);
 db.exec('ALTER TABLE ai_assistants DROP COLUMN show_action_steps; ALTER TABLE ai_assistants DROP COLUMN streaming_reply;');
 db.exec('ALTER TABLE raven_cat_ai_schedules DROP COLUMN system_calendar;');
 db.exec('DROP TABLE IF EXISTS assistant_nickname_changes; ALTER TABLE ai_assistants DROP COLUMN nickname;');
 removeSummaryModelSchema(db);
}
function removeSummaryModelSchema(db) {
 db.exec('ALTER TABLE chat_summary_request_settings DROP COLUMN model_config_id; ALTER TABLE chat_summary_request_settings DROP COLUMN group_trigger_count; ALTER TABLE chat_summary_request_settings DROP COLUMN primary_limit;');
}

function installLegacyNicknameAudit(db) {
 db.exec('ALTER TABLE ai_assistants DROP COLUMN show_action_steps; ALTER TABLE ai_assistants DROP COLUMN streaming_reply;');
 db.exec('ALTER TABLE raven_cat_ai_schedules DROP COLUMN system_calendar;');
 db.exec(`CREATE TABLE assistant_nickname_changes (id INTEGER PRIMARY KEY AUTOINCREMENT,
 assistant_id TEXT NOT NULL REFERENCES ai_assistants(id) ON DELETE CASCADE, previous_nickname TEXT,
 nickname TEXT, acknowledged INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);`);
}

function seed(db){
 const t='2026-10-10T12:00:00.000Z';
 db.prepare("INSERT INTO ai_assistants(id,agent_id,name,model,created_at,updated_at) VALUES ('ai-proof','agent-proof','测试角色','test-model',?,?)").run(t,t);
 db.prepare("INSERT INTO sessions(id,ai_assistant_id,name,created_at,updated_at) VALUES ('direct-proof','ai-proof','测试单聊',?,?)").run(t,t);
 db.exec("INSERT INTO chat_conversations VALUES ('direct-proof','direct'); INSERT INTO chat_conversations VALUES ('group-proof','group');");
 db.prepare("INSERT INTO group_chats(id,name,created_at,updated_at) VALUES ('group-proof','测试群聊',?,?)").run(t,t);
 const insert=db.prepare('INSERT INTO messages(id,session_id,text,is_me,sender_type,created_at) VALUES (?,?,?,?,?,?)');
 insert.run(41,'direct-proof','单聊保留正文',1,'user',t);insert.run(42,'group-proof','群聊保留正文',0,'assistant',t);
 db.prepare("INSERT INTO protocols(id,ai_assistant_id,content,created_at,updated_at) VALUES ('protocol-proof','ai-proof','保留协议正文',?,?)").run(t,t);
 const profile=db.prepare('SELECT id FROM user_profile LIMIT 1').get().id;
 db.prepare("INSERT INTO memory_pools(id,user_profile_id,ai_assistant_id,created_at,updated_at) VALUES ('pool-proof',?,'ai-proof',?,?)").run(profile,t,t);
 db.prepare("INSERT INTO memory_items(id,pool_id,content,normalized_content,remembered_at,created_at,updated_at) VALUES ('memory-proof','pool-proof','保留记忆正文','保留记忆正文',?,?,?)").run(t,t,t);
 db.exec("INSERT INTO memory_item_embeddings(memory_id,content_revision,status,model_fingerprint,model_name,vector_json,dimension) VALUES ('memory-proof',1,'ready','test-fingerprint','test-embedding','[0.25,0.75]',2)");
 db.exec("INSERT INTO memory_trigger_groups VALUES ('trigger-proof','pool-proof',1); INSERT INTO memory_trigger_keywords VALUES ('trigger-proof','保留','保留',0); INSERT INTO memory_passive_associations VALUES ('trigger-proof','memory-proof'); INSERT INTO memory_passive_disabled VALUES ('trigger-proof','memory-proof');");
 db.prepare("INSERT INTO chat_summary_segments(id,conversation_id,sequence,content,time_zone,created_at,updated_at) VALUES ('summary-proof','direct-proof',1,'保留摘要正文','Asia/Shanghai',?,?)").run(t,t);
 db.prepare("INSERT INTO moments(id,author_type,author_id,author_name_snapshot,content,created_at) VALUES ('moment-proof','user',?,'测试用户','保留朋友圈正文',?)").run(profile,t);
 db.prepare("INSERT INTO mcp_servers(id,name,url,created_at,updated_at) VALUES ('mcp-proof','测试服务','https://example.invalid/mcp',?,?)").run(t,t);
 db.exec("INSERT INTO mcp_server_assistants VALUES ('mcp-proof','ai-proof')");
 db.prepare("INSERT INTO mcp_tool_grants(server_id,remote_tool_name,local_tool_name,schema_fingerprint,updated_at) VALUES ('mcp-proof','remote','local','test',?)").run(t);
 db.prepare("INSERT INTO raven_cat_ai_schedules(schedule_id,owner_ai_id,remind_at,summary,details,status,created_at,updated_at) VALUES ('schedule-proof','ai-proof',?,'保留日程','保留日程正文','scheduled',?,?)").run(t,t,t);
}

/** 构造发布时的真实词表契约，升级用例不把新版表伪标为旧版本。 */
function installLegacySummary(db) {
 db.exec('ALTER TABLE ai_assistants DROP COLUMN show_token_usage;');
 db.exec('ALTER TABLE chat_summary_segments DROP COLUMN level; ALTER TABLE chat_summary_segments DROP COLUMN compaction_id; ALTER TABLE chat_summary_segments DROP COLUMN context_sequence; DROP TABLE chat_summary_settings;');
}
function installLegacyTriggers(db, version) {
 removeServiceSchema(db);
 installLegacySummary(db);
 const words=db.prepare('SELECT t.id,t.pool_id,k.keyword,k.normalized_keyword FROM memory_trigger_groups t JOIN memory_trigger_keywords k ON k.group_id=t.id').all();
 const associations=db.prepare('SELECT * FROM memory_passive_associations').all();
 const disabled=db.prepare('SELECT * FROM memory_passive_disabled').all();
 db.exec(`DROP TABLE memory_passive_associations; DROP TABLE memory_passive_disabled; DROP TABLE memory_trigger_keywords; DROP TABLE memory_trigger_groups;
 CREATE TABLE memory_passive_triggers (id TEXT PRIMARY KEY,pool_id TEXT NOT NULL REFERENCES memory_pools(id) ON DELETE CASCADE,keyword TEXT NOT NULL,normalized_keyword TEXT NOT NULL,UNIQUE(pool_id,normalized_keyword));
 CREATE TABLE memory_passive_associations (trigger_id TEXT NOT NULL REFERENCES memory_passive_triggers(id) ON DELETE CASCADE,memory_id TEXT NOT NULL REFERENCES memory_items(id) ON DELETE CASCADE,PRIMARY KEY(trigger_id,memory_id));
 CREATE TABLE memory_passive_disabled (trigger_id TEXT NOT NULL REFERENCES memory_passive_triggers(id) ON DELETE CASCADE,memory_id TEXT NOT NULL REFERENCES memory_items(id) ON DELETE CASCADE,PRIMARY KEY(trigger_id,memory_id));`);
 for(const row of words)db.prepare('INSERT INTO memory_passive_triggers VALUES (?,?,?,?)').run(row.id,row.pool_id,row.keyword,row.normalized_keyword);
 for(const row of associations)db.prepare('INSERT INTO memory_passive_associations VALUES (?,?)').run(row.trigger_id,row.memory_id);
 for(const row of disabled)db.prepare('INSERT INTO memory_passive_disabled VALUES (?,?)').run(row.trigger_id,row.memory_id);
 db.exec(`ALTER TABLE group_chat_members DROP COLUMN muted; ALTER TABLE group_chat_members DROP COLUMN joined_during_plan_id; DROP TABLE group_chat_history; PRAGMA user_version=${version}`);
}

const db=create();
await bootstrapSqlite(createSqliteExecutor(db));
assert.equal(db.prepare('PRAGMA user_version').get().user_version,DATABASE_SCHEMA_VERSION);
for(const retired of ['memories','memory_entries','capability_bindings','raven_cat_self_wakes','raven_cat_contact_traces','chat_tool_package_exposure']) assert.ok(!tables(db).includes(retired));
assert.ok(!tables(db).includes('call_background_legacy_migration'),'新库不创建旧文件迁移标记');
seed(db);check(db);
const schema=structure(db);
// 183 → 184：已有模型的上限保留，字段按自动模式开始。
{
 const upgrade = create();
 const connection = createSqliteExecutor(upgrade);
 await bootstrapSqlite(connection);
 seed(upgrade);
 upgrade.exec(`UPDATE ai_assistants SET max_tokens=2048 WHERE id='ai-proof';
  INSERT INTO auxiliary_model_configs(id,capability_kind,name,base_url,model,max_tokens,created_at,updated_at)
   VALUES ('aux-proof','ocr','视觉','https://example.invalid','vision',4096,'old','old');
  INSERT INTO group_chat_admin_configs(group_id,name,model,max_tokens,created_at,updated_at)
   VALUES ('group-proof','管理员','admin',512,'old','old');
  ALTER TABLE ai_assistants DROP COLUMN max_tokens_field;
  ALTER TABLE auxiliary_model_configs DROP COLUMN max_tokens_field;
  ALTER TABLE group_chat_admin_configs DROP COLUMN max_tokens_field;
  PRAGMA user_version=183;`);
 await bootstrapSqlite(connection);
 assert.equal(upgrade.prepare('PRAGMA user_version').get().user_version, DATABASE_SCHEMA_VERSION);
 for (const [table, value] of [['ai_assistants', 2048], ['auxiliary_model_configs', 4096], ['group_chat_admin_configs', 512]]) {
  const saved = upgrade.prepare(`SELECT max_tokens, max_tokens_field FROM ${table}`).get();
  assert.equal(saved.max_tokens, value);
  assert.equal(saved.max_tokens_field, null);
  assert.throws(() => upgrade.exec(`UPDATE ${table} SET max_tokens_field='invalid'`), /CHECK/u);
 }
 check(upgrade);
 upgrade.close();
}
// 179 → 180：旧表情包偏好退役，新的手动召唤默认开启，事务失败完整回滚。
{
 const upgrade=create();await bootstrapSqlite(createSqliteExecutor(upgrade));seed(upgrade);
 upgrade.exec(`ALTER TABLE ai_assistants DROP COLUMN manual_reply;
  ALTER TABLE ai_assistants ADD COLUMN confirm_sticker_before_sending INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE conversation_turn_state DROP COLUMN reply_requested;
  ALTER TABLE conversation_turn_state DROP COLUMN summon_requested;
  PRAGMA user_version=179;`);
 const raw=createSqliteExecutor(upgrade), original=data(upgrade);
 await assert.rejects(bootstrapSqlite({...raw,execAsync:async sql=>{
  if(sql.includes('PRAGMA user_version ='))throw new Error('手动召唤升级提交失败');
  return raw.execAsync(sql);
 }}),/手动召唤升级提交失败/);
 assert.equal(upgrade.prepare('PRAGMA user_version').get().user_version,179);
 assert.equal(upgrade.prepare('PRAGMA table_info(ai_assistants)').all().some(row=>row.name==='manual_reply'),false);
 await bootstrapSqlite(raw);
 assert.equal(upgrade.prepare('SELECT manual_reply FROM ai_assistants').get().manual_reply,1);
 assert.equal(upgrade.prepare('PRAGMA table_info(ai_assistants)').all().some(row=>row.name==='confirm_sticker_before_sending'),false);
 for(const table of original)for(const row of table.rows)delete row.confirm_sticker_before_sending;
 assert.deepEqual(data(upgrade),original);
 upgrade.exec('UPDATE ai_assistants SET manual_reply=0');
 await bootstrapSqlite(raw);
 assert.equal(upgrade.prepare('SELECT manual_reply FROM ai_assistants').get().manual_reply,0);
 check(upgrade);upgrade.close();
}
// 180 → 181：旧库无法从模型等设置的更新时间推断最后编辑的正文。
for (const { first, second, saved, expected, candidates } of [
 { first: '较早编辑的正文', second: '最近编辑的正文', expected: undefined, candidates: ['较早编辑的正文', '最近编辑的正文'] },
 { first: '相同正文', second: '相同正文', expected: '相同正文', candidates: [] },
 { first: '唯一正文', second: ' ', expected: '唯一正文', candidates: [] },
 { first: '群里的正文', second: null, saved: '已有全局正文', expected: '已有全局正文', candidates: ['群里的正文'] },
 { first: null, second: ' ', expected: undefined, candidates: [] },
]) {
 const upgrade = create();
 const connection = createSqliteExecutor(upgrade);
 await bootstrapSqlite(connection);
 seed(upgrade);
 upgrade.exec(`DROP TABLE prompt_legacy_group_admin_texts;
  ALTER TABLE group_chat_admin_configs ADD COLUMN system_prompt TEXT;
  INSERT INTO chat_conversations VALUES ('group-second','group');
  INSERT INTO group_chats(id,name,created_at,updated_at) VALUES('group-second','第二个群','2026-11-02','2026-11-02');
  PRAGMA user_version=180;`);
 const insert = upgrade.prepare(`INSERT INTO group_chat_admin_configs
  (group_id,name,model,system_prompt,created_at,updated_at) VALUES (?,'管理员','admin-model',?,?,?)`);
 insert.run('group-proof', first, '2026-11-01', '2026-11-01');
 insert.run('group-second', second, '2026-11-02', '2026-11-02');
 upgrade.exec("UPDATE group_chat_admin_configs SET model='新模型', updated_at='2026-11-03' WHERE group_id='group-proof'");
 const definitionId = 'scenario.group_admin_schedule';
 if (saved) upgrade.prepare('INSERT INTO prompt_default_overrides VALUES (?,?)').run(definitionId, saved);

 await bootstrapSqlite(connection);
 assert.equal(upgrade.prepare('SELECT content FROM prompt_default_overrides WHERE definition_id=?').get(definitionId)?.content, expected);
 const readCandidates = () => upgrade.prepare('SELECT group_name,content FROM prompt_legacy_group_admin_texts ORDER BY group_id').all();
 assert.deepEqual(readCandidates().map(row => row.content), candidates);
 assert.ok(!upgrade.prepare('PRAGMA table_info(group_chat_admin_configs)').all().some(column => column.name === 'system_prompt'));
 assert.equal(upgrade.prepare("SELECT model FROM group_chat_admin_configs WHERE group_id='group-proof'").get().model, '新模型');
 if (candidates.length === 2) {
  assert.deepEqual(readCandidates().map(row => row.group_name), ['测试群聊', '第二个群']);
  await bootstrapSqlite(connection);
  assert.deepEqual(readCandidates().map(row => row.content), candidates);
  upgrade.exec("DELETE FROM group_chats WHERE id='group-second'");
  assert.deepEqual(readCandidates().map(row => row.content), [first]);
 }
 check(upgrade);
 upgrade.close();
}
// 177 → 178：默认强度不改变旧开关；失败时列与版本一起回滚。
{
 const upgrade=create();await bootstrapSqlite(createSqliteExecutor(upgrade));seed(upgrade);
 upgrade.exec("UPDATE ai_assistants SET disable_thinking=1; ALTER TABLE ai_assistants DROP COLUMN reasoning_effort; ALTER TABLE ai_assistants DROP COLUMN thinking_mode; PRAGMA user_version=177;");
 const raw=createSqliteExecutor(upgrade), original=data(upgrade);
 await assert.rejects(bootstrapSqlite({...raw,execAsync:async sql=>{
  if(sql.includes('PRAGMA user_version ='))throw new Error('强度升级提交失败');
  return raw.execAsync(sql);
 }}),/强度升级提交失败/);
 assert.equal(upgrade.prepare('PRAGMA user_version').get().user_version,177);
 assert.equal(upgrade.prepare('PRAGMA table_info(ai_assistants)').all().some(row=>row.name==='reasoning_effort'),false);
 await bootstrapSqlite(raw);
 assert.equal(upgrade.prepare('SELECT reasoning_effort FROM ai_assistants').get().reasoning_effort,'auto');
 assert.equal(upgrade.prepare('SELECT disable_thinking FROM ai_assistants').get().disable_thinking,1);
 assert.deepEqual(data(upgrade),original);
 assert.throws(()=>upgrade.prepare("UPDATE ai_assistants SET reasoning_effort='invalid'").run(),/CHECK/);
 await bootstrapSqlite(raw);check(upgrade);upgrade.close();
}
// 169 → 170：新字段与等待表原子升级；旧计划仍为一次性，续轮默认关闭。
const timingUpgrade=create();await bootstrapSqlite(createSqliteExecutor(timingUpgrade));seed(timingUpgrade);
timingUpgrade.exec("INSERT INTO raven_cat_contact_settings(id,created_at,updated_at) VALUES('default','2026-11-01','2026-11-01')");
removeScheduleTimingSchema(timingUpgrade);timingUpgrade.exec('PRAGMA user_version=169;');
const timingBefore=data(timingUpgrade),timingRaw=createSqliteExecutor(timingUpgrade);
await assert.rejects(bootstrapSqlite({ ...timingRaw,execAsync:async sql=>{
 if(sql.includes('PRAGMA user_version ='))throw new Error('日程升级提交失败');
 return timingRaw.execAsync(sql);
} }),/日程升级提交失败/);
assert.equal(timingUpgrade.prepare('PRAGMA user_version').get().user_version,169);
assert.ok(!timingUpgrade.prepare('PRAGMA table_info(raven_cat_ai_schedules)').all().some(row=>row.name==='recurrence_json'));
await bootstrapSqlite(timingRaw);check(timingUpgrade);
assert.deepEqual(data(timingUpgrade),timingBefore);
assert.equal(timingUpgrade.prepare('SELECT recurrence_json FROM raven_cat_ai_schedules').get().recurrence_json,null);
assert.equal(timingUpgrade.prepare('SELECT follow_up_enabled FROM raven_cat_contact_settings').get().follow_up_enabled,0);
timingUpgrade.close();
// 164 的真实结构没有主页封面表；建表和版本必须一起提交，升级不改已有资料。
const coverUpgrade=create(); await bootstrapSqlite(createSqliteExecutor(coverUpgrade)); seed(coverUpgrade);
removeScheduleTimingSchema(coverUpgrade);
coverUpgrade.exec('DROP TABLE assistant_profile_covers; PRAGMA user_version=164;');
const coverRaw=createSqliteExecutor(coverUpgrade), coverBefore=data(coverUpgrade);
await assert.rejects(bootstrapSqlite({ ...coverRaw, execAsync: async sql => {
 if(sql.includes('PRAGMA user_version =')) throw new Error('封面升级提交失败');
 return coverRaw.execAsync(sql);
} }), /封面升级提交失败/);
assert.equal(coverUpgrade.prepare('PRAGMA user_version').get().user_version,164);
assert.ok(!tables(coverUpgrade).includes('assistant_profile_covers'));
assert.deepEqual(data(coverUpgrade),coverBefore);
await bootstrapSqlite(coverRaw);
assert.equal(coverUpgrade.prepare('PRAGMA user_version').get().user_version,DATABASE_SCHEMA_VERSION);
assert.ok(tables(coverUpgrade).includes('assistant_profile_covers'));
assert.deepEqual(data(coverUpgrade),coverBefore); check(coverUpgrade); coverUpgrade.close();
// 151 的开关由实际模型选择迁出；失败回滚列与版本，正文、向量和失效引用均保留。
for (const selectedModelId of [null, 'previous-model', 'deleted-model']) {
 const memoryUpgrade=create(); await bootstrapSqlite(createSqliteExecutor(memoryUpgrade)); seed(memoryUpgrade);
 memoryUpgrade.prepare('UPDATE memory_model_settings SET embedding_model_config_id = ?').run(selectedModelId);
 // 151 尚未建立组合收藏，fixture 同时还原该版本的单侧皮肤表。
 removeServiceSchema(memoryUpgrade);memoryUpgrade.exec(`DROP TABLE chat_bubble_selections; DROP TABLE chat_bubble_preset_decorations; DROP TABLE chat_bubble_presets;
  CREATE TABLE chat_bubble_skins (role TEXT PRIMARY KEY CHECK(role IN ('user','ai')),
   media_asset_id TEXT NOT NULL REFERENCES media_assets(id), width INTEGER NOT NULL, height INTEGER NOT NULL, config_json TEXT NOT NULL);
  ALTER TABLE memory_model_settings DROP COLUMN embedding_enabled; PRAGMA user_version=151;`);
 const originalItems=memoryUpgrade.prepare('SELECT * FROM memory_items').all();
 const originalVectors=memoryUpgrade.prepare('SELECT * FROM memory_item_embeddings').all();
 const upgrade=createSqliteExecutor(memoryUpgrade);
 await assert.rejects(bootstrapSqlite({...upgrade,execAsync:async sql=>{
  if(sql.includes('PRAGMA user_version =')) throw new Error('记忆开关迁移提交失败');
  return upgrade.execAsync(sql);
 }}),/记忆开关迁移提交失败/);
 assert.equal(memoryUpgrade.prepare('PRAGMA user_version').get().user_version,151);
 assert.equal(memoryUpgrade.prepare('PRAGMA table_info(memory_model_settings)').all().some(column=>column.name==='embedding_enabled'),false);
 await bootstrapSqlite(upgrade);
 const settings=()=>({...memoryUpgrade.prepare('SELECT * FROM memory_model_settings').get()});
 assert.deepEqual(settings(),{id:1,embedding_model_config_id:selectedModelId,embedding_enabled:selectedModelId===null?0:1});
 assert.deepEqual(memoryUpgrade.prepare('SELECT * FROM memory_items').all(),originalItems);
 assert.deepEqual(memoryUpgrade.prepare('SELECT * FROM memory_item_embeddings').all(),originalVectors);
 memoryUpgrade.exec('UPDATE memory_model_settings SET embedding_enabled=0;');
 await bootstrapSqlite(upgrade);
 assert.deepEqual(settings(),{id:1,embedding_model_config_id:selectedModelId,embedding_enabled:0},'重复启动不重新开启');
 check(memoryUpgrade); memoryUpgrade.close();
}
// 148 升级到日程交接版本时，既有资料、外键和索引必须完整保留。
const scheduleUpgrade=create();
await bootstrapSqlite(createSqliteExecutor(scheduleUpgrade)); seed(scheduleUpgrade);
removeServiceSchema(scheduleUpgrade);scheduleUpgrade.exec('DROP TABLE raven_cat_ai_schedule_context; PRAGMA user_version=148;');
const scheduleBefore=data(scheduleUpgrade);
await bootstrapSqlite(createSqliteExecutor(scheduleUpgrade));
assert.deepEqual(data(scheduleUpgrade),scheduleBefore);
assert.deepEqual(structure(scheduleUpgrade),schema); check(scheduleUpgrade);
scheduleUpgrade.close();
// 147 的运行正文没有已读位：升级不补造旧红点，正式已读值与失败回滚均保留。
const readUpgrade=create(); await bootstrapSqlite(createSqliteExecutor(readUpgrade)); seed(readUpgrade);
removeServiceSchema(readUpgrade);readUpgrade.exec(`INSERT INTO messages(id,session_id,text,is_me,sender_type,is_read,created_at)
 VALUES (43,'direct-proof','已读正文',0,'assistant',1,'2026-10-27'),
        (44,'direct-proof','未读正文',0,'assistant',0,'2026-10-27');
 INSERT INTO conversation_turn_runs(run_id,session_id,kind,reply_cursor_at_claim,input_high_watermark,revision_at_claim,status,created_at)
 VALUES ('read-upgrade','direct-proof','user_reply',0,41,1,'superseded','2026-10-27');
 INSERT INTO chat_turn_presentations(run_id,session_id,state,updated_at) VALUES ('read-upgrade','direct-proof','interrupted','2026-10-27');
 INSERT INTO chat_turn_display_items(run_id,identity,version,snapshot_json,shown_version,shown_json,message_id)
 VALUES ('read-upgrade','unbound',1,'{}',1,'{}',NULL),
        ('read-upgrade','read',1,'{}',1,'{}',43),('read-upgrade','unread',1,'{}',1,'{}',44);
 DROP INDEX idx_chat_turn_display_unpersisted_unread;
 ALTER TABLE chat_turn_display_items DROP COLUMN is_read; PRAGMA user_version=147;`);
const readExecutor=createSqliteExecutor(readUpgrade);
await assert.rejects(bootstrapSqlite({ ...readExecutor, execAsync: async sql => {
 if(sql.startsWith('UPDATE chat_turn_display_items SET is_read')) throw new Error('已读迁移回填失败');
 return readExecutor.execAsync(sql);
} }),/已读迁移回填失败/);
assert.equal(readUpgrade.prepare('PRAGMA user_version').get().user_version,147);
assert.equal(readUpgrade.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('chat_turn_display_items') WHERE name='is_read'").get().n,0);
await bootstrapSqlite(readExecutor);
assert.deepEqual(readUpgrade.prepare('SELECT identity,is_read FROM chat_turn_display_items ORDER BY identity').all().map(row=>[row.identity,row.is_read]),
 [['read',1],['unbound',1],['unread',0]]);
readUpgrade.exec("UPDATE chat_turn_display_items SET is_read=0 WHERE identity='unbound'");
await bootstrapSqlite(readExecutor);
assert.equal(readUpgrade.prepare("SELECT is_read FROM chat_turn_display_items WHERE identity='unbound'").get().is_read,0,'重复初始化不重置新的已读事实');
check(readUpgrade); readUpgrade.close();
// 144 的图片记录只存错误码：新增原因列不重放识别，迁移失败整笔回滚。
const analysisUpgrade=create(); await bootstrapSqlite(createSqliteExecutor(analysisUpgrade)); seed(analysisUpgrade);
removeServiceSchema(analysisUpgrade);analysisUpgrade.exec(`
 INSERT INTO media_assets(id,storage_backend,storage_key,hash_algorithm,content_hash,mime_type,byte_size,status,created_at,updated_at)
 VALUES ('analysis-asset','persistent-image','moments/test.jpg','sha256','${'a'.repeat(64)}','image/jpeg',12,'ready','2026-10-25','2026-10-25');
 INSERT INTO moment_media(id,moment_id,media_asset_id,sort_order,analysis_status,analysis_error_code,created_at,updated_at)
 VALUES ('analysis-proof','moment-proof','analysis-asset',0,'failed','model_request_failed','2026-10-25','2026-10-25');
 ALTER TABLE moment_media DROP COLUMN analysis_error_message; PRAGMA user_version=144;
`);
const analysisBefore=data(analysisUpgrade), analysisSchemaBefore=structure(analysisUpgrade), analysisRaw=createSqliteExecutor(analysisUpgrade);
await assert.rejects(bootstrapSqlite({...analysisRaw,execAsync:async sql=>{
 if(sql.includes('PRAGMA user_version =')) throw new Error('识别原因迁移提交失败');
 return analysisRaw.execAsync(sql);
}}),/识别原因迁移提交失败/);
assert.deepEqual(data(analysisUpgrade),analysisBefore); assert.deepEqual(structure(analysisUpgrade),analysisSchemaBefore);
assert.equal(analysisUpgrade.prepare('PRAGMA user_version').get().user_version,144);
await bootstrapSqlite(analysisRaw);
assert.deepEqual({...analysisUpgrade.prepare('SELECT analysis_status,analysis_error_code,analysis_error_message FROM moment_media').get()},
 {analysis_status:'failed',analysis_error_code:'model_request_failed',analysis_error_message:null});
assert.deepEqual(structure(analysisUpgrade),schema); check(analysisUpgrade);
const upgradedAnalysisData=data(analysisUpgrade);
await bootstrapSqlite(analysisRaw);
assert.deepEqual(data(analysisUpgrade),upgradedAnalysisData); analysisUpgrade.close();
// 141 没有持久摘要队列：升级只补一次既有来源，失败回滚不留下队列或新版本号。
const queueUpgrade=create(); await bootstrapSqlite(createSqliteExecutor(queueUpgrade)); seed(queueUpgrade);
for(const {name} of queueUpgrade.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'chat_summary_queue_%'").all()) {
 queueUpgrade.exec(`DROP TRIGGER "${name}"`);
}
removeServiceSchema(queueUpgrade);queueUpgrade.exec('DROP TABLE chat_summary_work_queue; PRAGMA user_version=141;');
const queueBefore=data(queueUpgrade),queueSchemaBefore=structure(queueUpgrade),queueRaw=createSqliteExecutor(queueUpgrade);
await assert.rejects(bootstrapSqlite({...queueRaw,execAsync:async sql=>{
 if(sql.includes('PRAGMA user_version =')) throw new Error('摘要队列升级提交失败');
 return queueRaw.execAsync(sql);
}}),/摘要队列升级提交失败/);
assert.deepEqual(data(queueUpgrade),queueBefore);assert.deepEqual(structure(queueUpgrade),queueSchemaBefore);
assert.equal(queueUpgrade.prepare('PRAGMA user_version').get().user_version,141);
await bootstrapSqlite(queueRaw);
assert.deepEqual(queueUpgrade.prepare('SELECT conversation_id FROM chat_summary_work_queue WHERE revision>checked_revision ORDER BY conversation_id').all().map(row=>row.conversation_id),['direct-proof','group-proof']);
queueUpgrade.exec('UPDATE chat_summary_work_queue SET checked_revision=revision;');
await bootstrapSqlite(queueRaw);
assert.equal(queueUpgrade.prepare('SELECT COUNT(*) n FROM chat_summary_work_queue WHERE revision>checked_revision').get().n,0,'升级后的普通启动不再补扫来源');
assert.deepEqual(structure(queueUpgrade),schema);check(queueUpgrade);queueUpgrade.close();
// 140 的成员关系升级后仍启用、默认不禁言；退出历史表与新列必须一起回滚或提交。
const membershipUpgrade=create(); await bootstrapSqlite(createSqliteExecutor(membershipUpgrade)); seed(membershipUpgrade);
removeServiceSchema(membershipUpgrade);membershipUpgrade.exec("INSERT INTO group_chat_members(id,group_id,ai_assistant_id,agent_id,created_at,updated_at) VALUES ('old-member','group-proof','ai-proof','agent-proof','2026-10-10','2026-10-10'); ALTER TABLE group_chat_members DROP COLUMN muted; ALTER TABLE group_chat_members DROP COLUMN joined_during_plan_id; DROP TABLE group_chat_history; PRAGMA user_version=140;");
const membershipBefore=data(membershipUpgrade), membershipSchema=structure(membershipUpgrade), membershipRaw=createSqliteExecutor(membershipUpgrade);
await assert.rejects(bootstrapSqlite({...membershipRaw,execAsync:async sql=>{
 if(sql.includes('PRAGMA user_version =')) throw new Error('成员升级提交失败');
 return membershipRaw.execAsync(sql);
}}),/成员升级提交失败/);
assert.deepEqual(data(membershipUpgrade),membershipBefore); assert.deepEqual(structure(membershipUpgrade),membershipSchema);
await bootstrapSqlite(membershipRaw);
assert.deepEqual({...membershipUpgrade.prepare('SELECT enabled,muted,joined_during_plan_id FROM group_chat_members').get()}, {enabled:1,muted:0,joined_during_plan_id:null});
assert.deepEqual(structure(membershipUpgrade),schema); check(membershipUpgrade); membershipUpgrade.close();
// 138 升级按 AI 增加展示选择，不改写 Token 选择或消息；失败整笔回滚。
const displayUpgrade=create(); await bootstrapSqlite(createSqliteExecutor(displayUpgrade)); seed(displayUpgrade);
removeServiceSchema(displayUpgrade);displayUpgrade.exec("UPDATE ai_assistants SET show_token_usage=0; ALTER TABLE ai_assistants DROP COLUMN show_action_steps; ALTER TABLE ai_assistants DROP COLUMN streaming_reply; ALTER TABLE group_chat_members DROP COLUMN muted; ALTER TABLE group_chat_members DROP COLUMN joined_during_plan_id; DROP TABLE group_chat_history; PRAGMA user_version=138;");
const displayBefore=data(displayUpgrade), displaySchemaBefore=structure(displayUpgrade), displayRaw=createSqliteExecutor(displayUpgrade);
await assert.rejects(bootstrapSqlite({...displayRaw,execAsync:async sql=>{
 if(sql.includes('PRAGMA user_version =')) throw new Error('展示配置迁移提交失败');
 return displayRaw.execAsync(sql);
}}),/展示配置迁移提交失败/);
assert.deepEqual(data(displayUpgrade),displayBefore);
assert.deepEqual(structure(displayUpgrade),displaySchemaBefore);
assert.equal(displayUpgrade.prepare('PRAGMA user_version').get().user_version,138);
await bootstrapSqlite(displayRaw);
assert.equal(displayUpgrade.prepare('SELECT show_action_steps FROM ai_assistants').get().show_action_steps,1);
assert.equal(displayUpgrade.prepare('SELECT show_token_usage FROM ai_assistants').get().show_token_usage,0);
assert.deepEqual(displayUpgrade.prepare('SELECT * FROM messages ORDER BY id').all(),db.prepare('SELECT * FROM messages ORDER BY id').all());
displayUpgrade.exec('UPDATE ai_assistants SET show_action_steps=0;');
await bootstrapSqlite(displayRaw);
assert.equal(displayUpgrade.prepare('SELECT show_action_steps FROM ai_assistants').get().show_action_steps,0,'重复启动保留关闭选择');
check(displayUpgrade); displayUpgrade.close();
// 139 升级保留现有资料；新旧角色默认跟随主题，提交失败回滚整笔迁移。
const streamingUpgrade=create(); await bootstrapSqlite(createSqliteExecutor(streamingUpgrade)); seed(streamingUpgrade);
removeServiceSchema(streamingUpgrade);streamingUpgrade.exec('ALTER TABLE ai_assistants DROP COLUMN streaming_reply; ALTER TABLE group_chat_members DROP COLUMN muted; ALTER TABLE group_chat_members DROP COLUMN joined_during_plan_id; DROP TABLE group_chat_history; PRAGMA user_version=139;');
const streamingBefore=data(streamingUpgrade), streamingSchemaBefore=structure(streamingUpgrade), streamingRaw=createSqliteExecutor(streamingUpgrade);
await assert.rejects(bootstrapSqlite({...streamingRaw,execAsync:async sql=>{
 if(sql.includes('PRAGMA user_version =')) throw new Error('回复方式迁移提交失败');
 return streamingRaw.execAsync(sql);
}}),/回复方式迁移提交失败/);
assert.deepEqual(data(streamingUpgrade),streamingBefore);
assert.deepEqual(structure(streamingUpgrade),streamingSchemaBefore);
assert.equal(streamingUpgrade.prepare('PRAGMA user_version').get().user_version,139);
await bootstrapSqlite(streamingRaw);
assert.equal(streamingUpgrade.prepare('SELECT streaming_reply FROM ai_assistants').get().streaming_reply,null);
assert.deepEqual(structure(streamingUpgrade),schema);
for(const choice of [1,0,null]) {
 streamingUpgrade.prepare('UPDATE ai_assistants SET streaming_reply=?').run(choice);
 await bootstrapSqlite(streamingRaw);
 assert.equal(streamingUpgrade.prepare('SELECT streaming_reply FROM ai_assistants').get().streaming_reply,choice);
}
check(streamingUpgrade); streamingUpgrade.close();
// 130 的展示快照已存在，新增运行状态列不得改变可见版本或回合资格。
const observableUpgrade=create(); await bootstrapSqlite(createSqliteExecutor(observableUpgrade)); seed(observableUpgrade);
installLegacyNicknameAudit(observableUpgrade);
removeServiceSchema(observableUpgrade);observableUpgrade.exec(`INSERT INTO conversation_turn_state(session_id,reply_cursor,revision,updated_at) VALUES ('direct-proof',0,7,'2026-10-15');
 INSERT INTO conversation_turn_runs(run_id,session_id,kind,reply_cursor_at_claim,input_high_watermark,revision_at_claim,status,created_at)
 VALUES ('display-proof','direct-proof','user_reply',0,41,7,'superseded','2026-10-15');
 INSERT INTO chat_turn_presentations(run_id,session_id,state,updated_at) VALUES ('display-proof','direct-proof','interrupted','2026-10-15');
 INSERT INTO chat_turn_display_items(run_id,identity,version,snapshot_json,shown_version,shown_json)
 VALUES ('display-proof','display-proof:1',2,'{"text":"hidden tail"}',1,'{"text":"shown prefix"}');
 ALTER TABLE conversation_turn_state DROP COLUMN host_request_revision;
 ALTER TABLE conversation_turn_state DROP COLUMN host_request_input_id;
 ALTER TABLE conversation_turn_state DROP COLUMN host_request_status;
 ALTER TABLE conversation_turn_state DROP COLUMN host_request_at;
 ALTER TABLE chat_turn_presentations DROP COLUMN phase;
 ALTER TABLE chat_turn_presentations DROP COLUMN phase_at;
 ALTER TABLE chat_summary_request_settings DROP COLUMN primary_limit;
 ALTER TABLE group_chat_members DROP COLUMN muted; ALTER TABLE group_chat_members DROP COLUMN joined_during_plan_id; DROP TABLE group_chat_history; PRAGMA user_version=130;`);
const savedDisplay=observableUpgrade.prepare('SELECT * FROM chat_turn_display_items').all();
const observableExecutor=createSqliteExecutor(observableUpgrade);
await assert.rejects(bootstrapSqlite({ ...observableExecutor, execAsync: async sql => {
 if(sql.includes('PRAGMA user_version =')) throw new Error('运行状态迁移提交失败');
 return observableExecutor.execAsync(sql);
} }),/运行状态迁移提交失败/);
assert.equal(observableUpgrade.prepare('PRAGMA user_version').get().user_version,130);
assert.equal(observableUpgrade.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('chat_turn_presentations') WHERE name='phase'").get().n,0);
assert.deepEqual(observableUpgrade.prepare('SELECT * FROM chat_turn_display_items').all(),savedDisplay);
await bootstrapSqlite(createSqliteExecutor(observableUpgrade));
assert.deepEqual(observableUpgrade.prepare('SELECT * FROM chat_turn_display_items').all(),savedDisplay);
assert.equal(observableUpgrade.prepare('SELECT revision FROM conversation_turn_state').get().revision,7);
assert.equal(observableUpgrade.prepare('SELECT phase FROM chat_turn_presentations').get().phase,'preparing');
assert.equal(observableUpgrade.prepare('PRAGMA user_version').get().user_version,DATABASE_SCHEMA_VERSION);
check(observableUpgrade); observableUpgrade.close();
// 131 的真机故障：过程没有屏幕回执、完成后卡在交付、输入被误判为展示中断。
const publicationUpgrade=create(); await bootstrapSqlite(createSqliteExecutor(publicationUpgrade)); seed(publicationUpgrade);
for (const [runId, status, displayState, reason] of [
 ['old-process','superseded','interrupted','new_input'],
 ['old-pacing','committed','interrupted','new_input'],
 ['old-finished','committed','open',null],
 ['old-restarted','committed','interrupted','process_restarted'],
 ['old-timeout','committed','interrupted','execution_host_timeout'],
]) {
 publicationUpgrade.prepare(`INSERT INTO conversation_turn_runs(run_id,session_id,kind,reply_cursor_at_claim,input_high_watermark,revision_at_claim,status,created_at)
 VALUES (?,'direct-proof','user_reply',0,41,2,?,'2026-10-15')`).run(runId,status);
 publicationUpgrade.prepare(`INSERT INTO chat_turn_presentations(run_id,session_id,state,reason,updated_at) VALUES (?,'direct-proof',?,?,'2026-10-15')`).run(runId,displayState,reason);
 const add = (identity, kind, text, canonical, published) => {
  let messageId = null;
  if(canonical) messageId=Number(publicationUpgrade.prepare(`INSERT INTO messages(session_id,text,is_me,sender_type,created_at) VALUES ('direct-proof',?,0,?,'2026-10-15')`).run(text,kind==='tool'?'system':kind).lastInsertRowid);
  const json=JSON.stringify({runId,kind,text});
  publicationUpgrade.prepare(`INSERT INTO chat_turn_display_items(run_id,identity,version,snapshot_json,shown_version,shown_json,message_id) VALUES (?,?,1,?,?,?,?)`).run(runId,identity,json,published?1:0,published?json:null,messageId);
 };
 add(runId+':process','reasoning','可恢复的过程',status==='committed',false);
 add(runId+':body','assistant','已经交付',status==='committed',true);
 if(!['old-finished','old-restarted'].includes(runId)) add(runId+':tail','assistant','未交付尾部',status==='committed',false);
}
installLegacyNicknameAudit(publicationUpgrade);
removeServiceSchema(publicationUpgrade);publicationUpgrade.exec('ALTER TABLE chat_summary_request_settings DROP COLUMN primary_limit; ALTER TABLE group_chat_members DROP COLUMN muted; ALTER TABLE group_chat_members DROP COLUMN joined_during_plan_id; DROP TABLE group_chat_history; PRAGMA user_version=131');
await bootstrapSqlite(createSqliteExecutor(publicationUpgrade));
assert.equal(publicationUpgrade.prepare("SELECT shown_json FROM chat_turn_display_items WHERE identity='old-process:process'").get().shown_json.includes('可恢复的过程'),true);
assert.equal(publicationUpgrade.prepare("SELECT shown_json FROM chat_turn_display_items WHERE identity='old-process:tail'").get().shown_json,null);
assert.equal(publicationUpgrade.prepare("SELECT shown_json FROM chat_turn_display_items WHERE identity='old-pacing:tail'").get().shown_json.includes('未交付尾部'),true);
assert.equal(publicationUpgrade.prepare("SELECT state FROM chat_turn_presentations WHERE run_id='old-finished'").get().state,'completed');
assert.equal(publicationUpgrade.prepare("SELECT state FROM chat_turn_presentations WHERE run_id='old-restarted'").get().state,'completed');
assert.equal(publicationUpgrade.prepare("SELECT shown_json FROM chat_turn_display_items WHERE identity='old-timeout:tail'").get().shown_json,null);
check(publicationUpgrade); publicationUpgrade.close();
// 120/121 的库确实没有新列；升级保留原资料，后续启动不覆盖关闭选择。
for (const version of [120, 121]) {
 const previous=create(); await bootstrapSqlite(createSqliteExecutor(previous)); seed(previous);
 const previousData=data(previous);
 removeNicknameSchema(previous);
 previous.exec(`ALTER TABLE ai_assistants DROP COLUMN show_token_usage; ALTER TABLE group_chat_members DROP COLUMN muted; ALTER TABLE group_chat_members DROP COLUMN joined_during_plan_id; DROP TABLE group_chat_history; PRAGMA user_version=${version};`);
 await bootstrapSqlite(createSqliteExecutor(previous));
 assert.deepEqual(data(previous),previousData); assert.deepEqual(structure(previous),schema);
 previous.exec("UPDATE ai_assistants SET show_token_usage=0 WHERE id='ai-proof';");
 await bootstrapSqlite(createSqliteExecutor(previous));
 assert.equal(previous.prepare("SELECT show_token_usage FROM ai_assistants WHERE id='ai-proof'").get().show_token_usage,0);
 check(previous); previous.close();
}
// 135 的既有日程保持仅内部；新字段与版本一起提交，失败必须整体回滚。
const calendarUpgrade=create(); await bootstrapSqlite(createSqliteExecutor(calendarUpgrade)); seed(calendarUpgrade);
removeServiceSchema(calendarUpgrade);calendarUpgrade.exec('ALTER TABLE ai_assistants DROP COLUMN show_action_steps; ALTER TABLE ai_assistants DROP COLUMN streaming_reply; ALTER TABLE raven_cat_ai_schedules DROP COLUMN system_calendar; ALTER TABLE chat_summary_request_settings DROP COLUMN primary_limit; ALTER TABLE group_chat_members DROP COLUMN muted; ALTER TABLE group_chat_members DROP COLUMN joined_during_plan_id; DROP TABLE group_chat_history; PRAGMA user_version=135;');
const calendarBefore=data(calendarUpgrade), calendarRaw=createSqliteExecutor(calendarUpgrade);
await assert.rejects(bootstrapSqlite({...calendarRaw,execAsync:async sql=>{
 if(sql.includes('PRAGMA user_version =')) throw new Error('日历迁移提交失败');
 return calendarRaw.execAsync(sql);
}}),/日历迁移提交失败/);
assert.deepEqual(data(calendarUpgrade),calendarBefore);
assert.equal(calendarUpgrade.prepare('PRAGMA user_version').get().user_version,135);
await bootstrapSqlite(calendarRaw);
assert.equal(calendarUpgrade.prepare("SELECT system_calendar FROM raven_cat_ai_schedules WHERE schedule_id='schedule-proof'").get().system_calendar,0);
assert.deepEqual(structure(calendarUpgrade),schema); check(calendarUpgrade); calendarUpgrade.close();
// 136 的原消息和业务数据原样升级，版本表与 user_version 同事务建立。
const replayUpgrade = create();
await bootstrapSqlite(createSqliteExecutor(replayUpgrade));
seed(replayUpgrade);
replayUpgrade.exec(`ALTER TABLE messages DROP COLUMN model_replay_json;
  INSERT INTO messages(session_id,text,is_me,sender_type,created_at)
  VALUES ('direct-proof','旧思考卡片',0,'reasoning','2026-10-10');
  PRAGMA user_version=189;`);
await bootstrapSqlite(createSqliteExecutor(replayUpgrade));
assert.equal(replayUpgrade.prepare("SELECT text FROM messages WHERE sender_type='reasoning'").get().text, '旧思考卡片');
assert.equal(replayUpgrade.prepare('SELECT COUNT(*) AS n FROM messages WHERE model_replay_json IS NOT NULL').get().n, 0);
replayUpgrade.close();

const groupReplyUpgrade = create();
await bootstrapSqlite(createSqliteExecutor(groupReplyUpgrade));
seed(groupReplyUpgrade);
groupReplyUpgrade.exec(`ALTER TABLE group_chats DROP COLUMN streaming_reply;
  ALTER TABLE group_chats DROP COLUMN allow_multiple_bubbles;
  PRAGMA user_version=190;`);
await bootstrapSqlite(createSqliteExecutor(groupReplyUpgrade));
assert.deepEqual({ ...groupReplyUpgrade.prepare("SELECT name, streaming_reply, allow_multiple_bubbles FROM group_chats WHERE id='group-proof'").get() },
  { name: '测试群聊', streaming_reply: 0, allow_multiple_bubbles: 1 });
assert.deepEqual(structure(groupReplyUpgrade), schema);
groupReplyUpgrade.close();

const versionUpgrade=create(); await bootstrapSqlite(createSqliteExecutor(versionUpgrade)); seed(versionUpgrade);
removeServiceSchema(versionUpgrade);versionUpgrade.exec('ALTER TABLE ai_assistants DROP COLUMN show_action_steps; ALTER TABLE ai_assistants DROP COLUMN streaming_reply; DROP TABLE chat_reply_versions; DROP TABLE chat_reply_version_sets; ALTER TABLE chat_summary_request_settings DROP COLUMN primary_limit; ALTER TABLE group_chat_members DROP COLUMN muted; ALTER TABLE group_chat_members DROP COLUMN joined_during_plan_id; DROP TABLE group_chat_history; PRAGMA user_version=136;');
const versionBefore=data(versionUpgrade), versionRaw=createSqliteExecutor(versionUpgrade);
await assert.rejects(bootstrapSqlite({...versionRaw,execAsync:async sql=>{
 if(sql.includes('PRAGMA user_version =')) throw new Error('回复版本迁移提交失败');
 return versionRaw.execAsync(sql);
}}),/回复版本迁移提交失败/);
assert.deepEqual(data(versionUpgrade),versionBefore);
assert.equal(versionUpgrade.prepare('PRAGMA user_version').get().user_version,136);
await bootstrapSqlite(versionRaw);
assert.equal(versionUpgrade.prepare('SELECT COUNT(*) n FROM chat_reply_versions').get().n,0);
assert.deepEqual(data(versionUpgrade).filter(table=>!['chat_reply_versions','chat_reply_version_sets'].includes(table.name)),
 versionBefore.map(table=>table.name==='ai_assistants'?{...table,rows:table.rows.map(row=>Object.assign(Object.create(null),row,{show_action_steps:1,streaming_reply:null}))}:table));
assert.deepEqual(structure(versionUpgrade),schema); check(versionUpgrade); versionUpgrade.close();

// 108 与 116 已持久化这些事实。升级和重复启动应保留结构化 @、历史身份、置顶、回合、资料和日程。
const archivedAt = '2026-10-10T12:00:00.000Z';
const groupMentionMetadata = JSON.stringify({
  groupChat: {
    groupId: 'group-proof',
    mentions: [{
      actorType: 'assistant',
      actorAssistantId: 'ai-proof',
      target: { targetType: 'user', userProfileId: 'self', displayNameAtSend: '发送时的昵称' },
    }],
  },
});
db.prepare("UPDATE messages SET agent_id = 'actor-at-send', metadata_json = ? WHERE id = 42").run(groupMentionMetadata);
db.exec(`
 INSERT INTO group_chat_members(id,group_id,ai_assistant_id,agent_id,created_at,updated_at)
 VALUES ('member-proof','group-proof','ai-proof','agent-proof','${archivedAt}','${archivedAt}');
 INSERT INTO group_speech_plans(id,group_id,status,created_at,updated_at)
 VALUES ('plan-proof','group-proof','completed','${archivedAt}','${archivedAt}');
 INSERT INTO group_speech_tasks(id,plan_id,group_id,ai_assistant_id,agent_id,sequence_order,source,status,created_at,updated_at)
 VALUES ('task-proof','plan-proof','group-proof','ai-proof','actor-at-send',0,'user_mention','completed','${archivedAt}','${archivedAt}');
 UPDATE sessions SET is_pinned = 1, pinned_at = NULL WHERE id = 'direct-proof';
 UPDATE group_chats SET is_pinned = 1, pinned_at = '${archivedAt}' WHERE id = 'group-proof';
 INSERT INTO conversation_turn_runs(run_id,session_id,kind,reply_cursor_at_claim,input_high_watermark,revision_at_claim,status,created_at)
 VALUES ('run-proof','group-proof','user_reply',0,42,0,'active','${archivedAt}');
 INSERT INTO conversation_turn_state(session_id,active_run_id,active_run_kind,updated_at)
 VALUES ('group-proof','run-proof','user_reply','${archivedAt}');
 UPDATE user_profile SET age = 0, identity = '已保存的人设', signature = '签名' WHERE id = 'self';
 UPDATE raven_cat_ai_schedules SET status = 'consumed', claimed_by_run_id = 'schedule-run-proof',
   claimed_at = '${archivedAt}', consumed_at = '${archivedAt}', completion_disposition = 'agent_terminal'
 WHERE schedule_id = 'schedule-proof';
 INSERT INTO assistant_tool_permissions(assistant_id,tool_name,enabled,updated_at)
 VALUES ('ai-proof','create_ai_schedule',0,'${archivedAt}');
 INSERT INTO ai_assistants(id,agent_id,name,model,created_at,updated_at)
 VALUES ('call-background-legacy-role','call-background-legacy-agent','待迁移背景的角色','test-model','${archivedAt}','${archivedAt}');
 INSERT INTO media_assets(id,storage_backend,storage_key,hash_algorithm,content_hash,mime_type,byte_size,status,created_at,updated_at)
 VALUES ('saved-call-background','persistent-image','call-backgrounds/test.jpg','sha256','${'b'.repeat(64)}','image/jpeg',12,'ready','${archivedAt}','${archivedAt}');
 INSERT INTO call_background_selection(id,media_asset_id,revision)
 VALUES ('ai-proof','saved-call-background',7);
`);
const before=data(db);
const statements=[];
await bootstrapSqlite(createSqliteExecutor(db,statements));
assert.deepEqual(data(db),before);
assert.deepEqual(structure(db),schema);
assert.ok(statements.every(sql=>!/(?:ALTER|DROP|CREATE)\s/i.test(sql)),'普通启动不重放 DDL');
assert.equal(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='messages'").get().seq,42);
// 公开版最终结构以108保存；正常记录全部保留，115的孤立MCP授权仍被清理。
removeNicknameSchema(db);installLegacyTriggers(db,108);
// 已保存的角色背景随数据库升级保留，待迁移的本机背景仍交给 Calls 接管。
db.exec(`
 CREATE TABLE call_background_legacy_migration (
   assistant_id TEXT PRIMARY KEY NOT NULL REFERENCES ai_assistants(id) ON DELETE CASCADE
 );
 INSERT INTO call_background_legacy_migration VALUES ('call-background-legacy-role');
`);
// 旧 Self Wake 表的存在就足以拒绝升级。失败时原有记录和版本号应保留。
db.exec("CREATE TABLE raven_cat_self_wakes AS SELECT 'old-wake' AS wake_id;");
const unsupportedWakeData = data(db);
await assert.rejects(bootstrapSqlite(createSqliteExecutor(db)), /仍包含旧开发结构/);
assert.deepEqual(data(db), unsupportedWakeData);
assert.equal(db.prepare('PRAGMA user_version').get().user_version, 108);
db.exec('DROP TABLE raven_cat_self_wakes; PRAGMA foreign_keys=OFF;');
db.exec("INSERT INTO mcp_server_assistants VALUES ('deleted-service','ai-proof')");
db.exec('PRAGMA foreign_keys=ON;');
await bootstrapSqlite(createSqliteExecutor(db));
assert.deepEqual(
  db.prepare('SELECT assistant_id FROM call_background_legacy_migration').all().map(row => row.assistant_id),
  ['call-background-legacy-role'],
  '升级保留待迁移角色',
);
db.exec('DROP TABLE call_background_legacy_migration;');
assert.deepEqual(data(db),before);
assert.deepEqual(structure(db),schema);
assert.equal(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='messages'").get().seq,42);check(db);

// 108 公开库已把翻译配置保存为资产，现行升级保留选择与两种提供方的连接。
{
 const upgrade = create();
 await bootstrapSqlite(createSqliteExecutor(upgrade));
 removeNicknameSchema(upgrade);
 installLegacyTriggers(upgrade, 108);
 upgrade.exec('ALTER TABLE auxiliary_model_configs ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;');
 const addAsset = upgrade.prepare(`INSERT INTO auxiliary_model_configs
   (id, capability_kind, name, base_url, api_key, model, metadata_json, enabled, created_at, updated_at)
   VALUES (?, 'translation', ?, ?, ?, ?, ?, ?, ?, ?)`);
 const stamp = '2026-10-07T10:00:00.000Z';
 addAsset.run('translation_legacy_ai', '旧 AI 翻译', 'https://translation.example.invalid/v1', 'test-ai-key',
   'test-text-model', JSON.stringify({ provider: 'aiModel', source: 'auto', target: 'zh' }), 1, stamp, stamp);
 addAsset.run('translation_legacy_tmt', '旧腾讯翻译', 'https://tmt.tencentcloudapi.com', 'test-tmt-key',
   'TextTranslate', JSON.stringify({ provider: 'tencentCloudTmt', source: 'auto', target: 'en',
     secretId: 'test-tmt-id', region: 'ap-shanghai', projectId: 7 }), 0, stamp, stamp);
 upgrade.exec(`INSERT INTO auxiliary_model_initial_defaults (capability_kind, model_config_id, initialized)
   VALUES ('translation', 'translation_legacy_ai', 1);
   UPDATE translation_settings SET model_config_id = 'translation_legacy_tmt' WHERE id = 1;`);
 const beforeUpgrade = data(upgrade);
 const raw = createSqliteExecutor(upgrade);
 const oldAssets = upgrade.prepare(`SELECT id, name, model, metadata_json, created_at, updated_at, base_url, api_key
   FROM auxiliary_model_configs WHERE capability_kind = 'translation' ORDER BY id`).all();

 await assert.rejects(bootstrapSqlite({ ...raw, execAsync: async sql => {
   if (sql.includes('PRAGMA user_version =')) throw new Error('模拟升级版本提交失败');
   await raw.execAsync(sql);
 } }), /模拟升级版本提交失败/);
 assert.equal(upgrade.prepare('PRAGMA user_version').get().user_version, 108);
 assert.deepEqual(data(upgrade), beforeUpgrade);

 await bootstrapSqlite(raw);
 const upgradedAssets = upgrade.prepare(`SELECT a.id, a.name, a.model, a.metadata_json, a.created_at, a.updated_at,
   COALESCE(g.base_url, a.base_url) AS base_url, COALESCE(k.api_key, a.api_key) AS api_key
   FROM auxiliary_model_configs a
   LEFT JOIN model_service_configs k ON k.id = a.service_config_id
   LEFT JOIN model_service_groups g ON g.id = k.group_id
   WHERE a.capability_kind = 'translation' ORDER BY a.id`).all();
 assert.deepEqual(upgradedAssets, oldAssets);
 assert.equal(upgrade.prepare('SELECT model_config_id FROM translation_settings WHERE id = 1').get().model_config_id,
   'translation_legacy_tmt');
 assert.equal(upgrade.prepare("SELECT model_config_id FROM auxiliary_model_initial_defaults WHERE capability_kind = 'translation'").get().model_config_id,
   'translation_legacy_ai');
 check(upgrade);
 upgrade.close();
}

// 116 基线也通过同一组迁移进入新版，业务数据和开关保持一致。
removeNicknameSchema(db);installLegacyTriggers(db,116);
await bootstrapSqlite(createSqliteExecutor(db));
assert.deepEqual(data(db),before);assert.deepEqual(structure(db),schema);check(db);
// 117 已经具有新版词组，只升级摘要结构，不重新迁移或改写记忆关系。
removeNicknameSchema(db);installLegacySummary(db);removeServiceSchema(db);db.exec('ALTER TABLE group_chat_members DROP COLUMN muted; ALTER TABLE group_chat_members DROP COLUMN joined_during_plan_id; DROP TABLE group_chat_history; PRAGMA user_version=117');
await bootstrapSqlite(createSqliteExecutor(db));
assert.deepEqual(data(db),before);assert.deepEqual(structure(db),schema);check(db);
// 118 的旧总开关升级为两个同值的独立开关；摘要正文和处理游标不变。
db.exec(`INSERT INTO chat_summary_settings (conversation_id,enabled,inject_enabled) VALUES ('direct-proof',0,0);
 INSERT INTO chat_summary_state (conversation_id,processed_cursor) VALUES ('direct-proof','["2026-10-10T12:00:00.000Z",41,0,41]');`);
const before118=data(db);
removeNicknameSchema(db);removeServiceSchema(db);db.exec('ALTER TABLE ai_assistants DROP COLUMN show_token_usage; ALTER TABLE chat_summary_settings DROP COLUMN fixed_message_id; ALTER TABLE chat_summary_settings DROP COLUMN inject_enabled; ALTER TABLE group_chat_members DROP COLUMN muted; ALTER TABLE group_chat_members DROP COLUMN joined_during_plan_id; DROP TABLE group_chat_history; PRAGMA user_version=118;');
await bootstrapSqlite(createSqliteExecutor(db));
assert.deepEqual(data(db),before118);assert.deepEqual(structure(db),schema);check(db);
db.exec("DELETE FROM chat_summary_settings; DELETE FROM chat_summary_state;");
// 122 已发布结构增加收藏表，既有角色配置与消息不改写；升级失败整体回滚。
const favoritesUpgrade=create();await bootstrapSqlite(createSqliteExecutor(favoritesUpgrade));seed(favoritesUpgrade);
const expectedFavoritesUpgrade=data(favoritesUpgrade);
removeNicknameSchema(favoritesUpgrade);removeServiceSchema(favoritesUpgrade);favoritesUpgrade.exec('DROP TABLE chat_favorites; ALTER TABLE group_chat_members DROP COLUMN muted; ALTER TABLE group_chat_members DROP COLUMN joined_during_plan_id; DROP TABLE group_chat_history; PRAGMA user_version=122;');
const beforeFavorites=data(favoritesUpgrade), favoriteExecutor=createSqliteExecutor(favoritesUpgrade);
await assert.rejects(bootstrapSqlite({...favoriteExecutor,execAsync:async sql=>{
 if(sql.includes('PRAGMA user_version ='))throw new Error('收藏升级失败');
 return favoriteExecutor.execAsync(sql);
}}),/收藏升级失败/);
assert.deepEqual(data(favoritesUpgrade),beforeFavorites);
assert.equal(favoritesUpgrade.prepare('PRAGMA user_version').get().user_version,122);
await bootstrapSqlite(favoriteExecutor);
assert.deepEqual(data(favoritesUpgrade),expectedFavoritesUpgrade);
assert.equal(favoritesUpgrade.prepare('SELECT COUNT(*) n FROM chat_favorites').get().n,0);
assert.equal(favoritesUpgrade.prepare('PRAGMA user_version').get().user_version,DATABASE_SCHEMA_VERSION);
check(favoritesUpgrade);favoritesUpgrade.close();
// 123 升级只新增摘要任务与请求设置；旧正文、摘要和处理状态不变。
const summaryUpgrade=create();await bootstrapSqlite(createSqliteExecutor(summaryUpgrade));seed(summaryUpgrade);
const beforeSummaryUpgrade=data(summaryUpgrade);
removeNicknameSchema(summaryUpgrade);removeServiceSchema(summaryUpgrade);summaryUpgrade.exec('DROP TABLE chat_summary_tasks; DROP TABLE chat_summary_request_settings; ALTER TABLE group_chat_members DROP COLUMN muted; ALTER TABLE group_chat_members DROP COLUMN joined_during_plan_id; DROP TABLE group_chat_history; PRAGMA user_version=123;');
await bootstrapSqlite(createSqliteExecutor(summaryUpgrade));
assert.deepEqual(data(summaryUpgrade),beforeSummaryUpgrade);check(summaryUpgrade);summaryUpgrade.close();
// 124 升级新增昵称，公开名称、聊天和其他资料保持不变。
const nicknameUpgrade=create();await bootstrapSqlite(createSqliteExecutor(nicknameUpgrade));seed(nicknameUpgrade);
const beforeNicknameUpgrade=data(nicknameUpgrade);
removeNicknameSchema(nicknameUpgrade);removeServiceSchema(nicknameUpgrade);nicknameUpgrade.exec('ALTER TABLE group_chat_members DROP COLUMN muted; ALTER TABLE group_chat_members DROP COLUMN joined_during_plan_id; DROP TABLE group_chat_history; PRAGMA user_version=124;');
await bootstrapSqlite(createSqliteExecutor(nicknameUpgrade));
assert.deepEqual(data(nicknameUpgrade),beforeNicknameUpgrade);check(nicknameUpgrade);nicknameUpgrade.close();
// 建库失败不留下表或版本；重试能够正常建立。
// 125 升级保留请求参数、群归属、正文与进度；模型选择初始化为明确的所属模型模式。
const modelUpgrade=create();await bootstrapSqlite(createSqliteExecutor(modelUpgrade));seed(modelUpgrade);
modelUpgrade.exec("INSERT INTO chat_summary_request_settings(conversation_id,timeout_seconds,max_output_tokens) VALUES ('group-proof',600,2048);");
installLegacyNicknameAudit(modelUpgrade);
removeSummaryModelSchema(modelUpgrade);removeServiceSchema(modelUpgrade);modelUpgrade.exec('ALTER TABLE group_chat_members DROP COLUMN muted; ALTER TABLE group_chat_members DROP COLUMN joined_during_plan_id; DROP TABLE group_chat_history; PRAGMA user_version=125;');
await bootstrapSqlite(createSqliteExecutor(modelUpgrade));
assert.deepEqual({...modelUpgrade.prepare("SELECT * FROM chat_summary_request_settings WHERE conversation_id='group-proof'").get()},
 {conversation_id:'group-proof',timeout_seconds:600,max_output_tokens:2048,model_config_id:null,group_trigger_count:40,primary_limit:null});
check(modelUpgrade);modelUpgrade.close();
// 191 的工具包展开表升级后直接退役，其他业务资料保持不变。
const openUpgrade=create();await bootstrapSqlite(createSqliteExecutor(openUpgrade));seed(openUpgrade);
openUpgrade.exec(`CREATE TABLE chat_tool_package_exposure (
  session_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
  assistant_id TEXT NOT NULL REFERENCES ai_assistants(id) ON DELETE CASCADE,
  package_id TEXT NOT NULL, idle_turns INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(session_id, assistant_id, package_id));
 INSERT INTO chat_tool_package_exposure VALUES ('direct-proof','ai-proof','memory',0);
 PRAGMA user_version=191;`);
const openBefore=data(openUpgrade).filter(table=>table.name!=='chat_tool_package_exposure');
await bootstrapSqlite(createSqliteExecutor(openUpgrade));
assert.equal(tables(openUpgrade).includes('chat_tool_package_exposure'),false,'旧跨轮展开表不得保留');
assert.deepEqual(data(openUpgrade),openBefore);
assert.deepEqual(structure(openUpgrade),schema);
openUpgrade.close();
// 126 的三轮状态表在升级中退役；所有其他业务资料和升级原子性保持不变。
const packageUpgrade=create();await bootstrapSqlite(createSqliteExecutor(packageUpgrade));seed(packageUpgrade);
const packageExpected=data(packageUpgrade);
installLegacyNicknameAudit(packageUpgrade);
removeServiceSchema(packageUpgrade);packageUpgrade.exec(`CREATE TABLE chat_tool_package_exposure (
  session_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
  assistant_id TEXT NOT NULL REFERENCES ai_assistants(id) ON DELETE CASCADE,
  package_id TEXT NOT NULL, remaining_turns INTEGER NOT NULL CHECK(remaining_turns BETWEEN 1 AND 3),
  PRIMARY KEY(session_id,assistant_id,package_id));
 INSERT INTO chat_tool_package_exposure VALUES ('direct-proof','ai-proof','memory',1);
 INSERT INTO chat_tool_package_exposure VALUES ('direct-proof','ai-proof','neteaseMusic',3);
 ALTER TABLE chat_summary_request_settings DROP COLUMN primary_limit;
 ALTER TABLE group_chat_members DROP COLUMN muted; ALTER TABLE group_chat_members DROP COLUMN joined_during_plan_id; DROP TABLE group_chat_history; PRAGMA user_version=126;`);
const packageBefore=data(packageUpgrade), packageBeforeSchema=structure(packageUpgrade), packageRaw=createSqliteExecutor(packageUpgrade);
await assert.rejects(bootstrapSqlite({...packageRaw,execAsync:async sql=>{
 if(sql.includes('PRAGMA user_version ='))throw new Error('注入工具包迁移提交失败');
 return packageRaw.execAsync(sql);
}}),/注入工具包迁移提交失败/);
assert.deepEqual(data(packageUpgrade),packageBefore);assert.deepEqual(structure(packageUpgrade),packageBeforeSchema);
assert.equal(packageUpgrade.prepare('PRAGMA user_version').get().user_version,126);
await bootstrapSqlite(packageRaw);
assert.deepEqual(data(packageUpgrade),packageExpected);assert.deepEqual(structure(packageUpgrade),schema);
assert.equal(packageUpgrade.prepare('PRAGMA user_version').get().user_version,DATABASE_SCHEMA_VERSION);
check(packageUpgrade);packageUpgrade.close();
// 196 → 197：旧思念档位迁入自由自然积满时间，保留个人偏好与历史，并补上续轮沉默上限/计数。
for (const [oldTempo, expectedMinutes] of [['fast', 720], ['normal', 1440], ['slow', 1440]]) {
 const upgrade = create(); await bootstrapSqlite(createSqliteExecutor(upgrade)); seed(upgrade);
 upgrade.exec(`INSERT INTO raven_cat_contact_settings(id,created_at,updated_at) VALUES('default','2026-11-01','2026-11-01');
  DROP TABLE raven_cat_longing_settings;
  CREATE TABLE raven_cat_longing_settings (id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 0,
    tempo TEXT NOT NULL DEFAULT 'normal' CHECK(tempo IN ('fast','normal','slow')));
  INSERT INTO raven_cat_longing_settings VALUES(1,1,'${oldTempo}');
  DROP TABLE raven_cat_longing_profiles;
  CREATE TABLE raven_cat_longing_profiles (ai_id TEXT PRIMARY KEY REFERENCES ai_assistants(id) ON DELETE CASCADE,
    start_ms INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0, preferences TEXT NOT NULL,
    moment_seq INTEGER NOT NULL DEFAULT 0, mail_id INTEGER NOT NULL DEFAULT 0);
  INSERT INTO raven_cat_longing_profiles(ai_id,start_ms,revision,preferences,moment_seq,mail_id)
    VALUES ('ai-proof',1000,3,'{"tempo":"slow","disabled":false,"items":[{"id":"i1","text":"等面试","date":"2026-12-01T00:00:00.000Z","leadHours":12}],"weights":{"moment":10,"mail":10,"expectation":15,"date":30}}',2,5);
  INSERT INTO raven_cat_longing_runs(run_id,ai_id,session_id,started_at,ended_at,status,summary,reply_revision)
    VALUES ('run-old','ai-proof','direct-proof','2026-11-02T00:00:00.000Z',NULL,'completed','旧活动',1);
  INSERT INTO raven_cat_longing_contacts(session_id,contact_at) VALUES ('direct-proof','2026-11-02T01:00:00.000Z');
  ALTER TABLE raven_cat_contact_settings DROP COLUMN follow_up_max_silent_count;
  ALTER TABLE raven_cat_ai_schedule_wait DROP COLUMN silent_streak;
  PRAGMA user_version=196;`);
 const raw = createSqliteExecutor(upgrade);
 await bootstrapSqlite(raw);
 assert.equal(upgrade.prepare('PRAGMA user_version').get().user_version, DATABASE_SCHEMA_VERSION);
 const migratedSettings = upgrade.prepare('SELECT enabled,natural_minutes FROM raven_cat_longing_settings WHERE id=1').get();
 assert.equal(migratedSettings.enabled, 1);
 assert.equal(migratedSettings.natural_minutes, expectedMinutes);
 const profile = upgrade.prepare("SELECT * FROM raven_cat_longing_profiles WHERE ai_id='ai-proof'").get();
 assert.equal(profile.start_ms, 1000);
 assert.equal(profile.revision, 3);
 assert.equal(profile.moment_seq, 2);
 assert.equal(profile.mail_id, 5);
 assert.equal(profile.last_action_at, 0);
 const preferences = JSON.parse(profile.preferences);
 assert.equal(preferences.naturalMinutes, 1440);
 assert.equal('tempo' in preferences, false);
 assert.equal(preferences.disabled, false);
 assert.deepEqual(preferences.items, [{ id: 'i1', text: '等面试', date: '2026-12-01T00:00:00.000Z', leadHours: 12 }]);
 assert.deepEqual(preferences.weights, { moment: 10, mail: 10, expectation: 15, date: 30 });
 assert.equal(upgrade.prepare("SELECT COUNT(*) n FROM raven_cat_longing_runs WHERE run_id='run-old'").get().n, 1);
 assert.equal(upgrade.prepare("SELECT contact_at FROM raven_cat_longing_contacts WHERE session_id='direct-proof'").get().contact_at,
   '2026-11-02T01:00:00.000Z');
 assert.equal(upgrade.prepare("SELECT follow_up_max_silent_count FROM raven_cat_contact_settings WHERE id='default'").get().follow_up_max_silent_count, 3);
 assert.equal(upgrade.prepare('PRAGMA table_info(raven_cat_ai_schedule_wait)').all().some(row => row.name === 'silent_streak'), true);
 check(upgrade); upgrade.close();
}
// 198 → 199：旧库升级保留原人设与业务资料，新增资料列初值为空且拒绝非法年龄。
{
 const upgrade=create(); await bootstrapSqlite(createSqliteExecutor(upgrade)); seed(upgrade);
 upgrade.exec(`UPDATE ai_assistants SET system_prompt='旧 AI 的长人设\n第二行' WHERE id='ai-proof';
  ALTER TABLE ai_assistants DROP COLUMN gender;
  ALTER TABLE ai_assistants DROP COLUMN age;
  ALTER TABLE ai_assistants DROP COLUMN signature;
  PRAGMA user_version=198;`);
 await bootstrapSqlite(createSqliteExecutor(upgrade));
 assert.equal(upgrade.prepare('PRAGMA user_version').get().user_version, DATABASE_SCHEMA_VERSION);
 const row=upgrade.prepare("SELECT gender,age,signature,system_prompt FROM ai_assistants WHERE id='ai-proof'").get();
 assert.deepEqual({gender:row.gender,age:row.age,signature:row.signature},{gender:'',age:null,signature:''},'升级后资料字段初值为空');
 assert.equal(row.system_prompt,'旧 AI 的长人设\n第二行','升级保留旧 AI 原人设');
 assert.throws(()=>upgrade.prepare("UPDATE ai_assistants SET age=-1 WHERE id='ai-proof'").run(),/CHECK/u);
 assert.equal(upgrade.prepare("UPDATE ai_assistants SET age=0 WHERE id='ai-proof'").run().changes,1,'年龄 0 有效');
 assert.deepEqual(structure(upgrade),schema);
 check(upgrade);upgrade.close();
}
// 199 → 200：升级后保留跟进开关与间隔，手动发送默认仍结束等待。
{
 const upgrade=create(); await bootstrapSqlite(createSqliteExecutor(upgrade));
 upgrade.exec(`INSERT INTO raven_cat_contact_settings(id,follow_up_enabled,follow_up_interval_minutes,created_at,updated_at)
  VALUES('default',1,6,'2026-12-18','2026-12-18');
  ALTER TABLE raven_cat_contact_settings DROP COLUMN stop_follow_up_on_manual_message;
  PRAGMA user_version=199;`);
 await bootstrapSqlite(createSqliteExecutor(upgrade));
 const row=upgrade.prepare('SELECT follow_up_enabled,follow_up_interval_minutes,stop_follow_up_on_manual_message FROM raven_cat_contact_settings').get();
 assert.deepEqual({...row},{follow_up_enabled:1,follow_up_interval_minutes:6,stop_follow_up_on_manual_message:1});
 assert.deepEqual(structure(upgrade),schema);
 check(upgrade);upgrade.close();
}
// 200 起升级：移除已退役的 next_follow_up_minutes 列，保留已有日程且失败整笔回滚。
{
 const upgrade=create(); await bootstrapSqlite(createSqliteExecutor(upgrade)); seed(upgrade);
 upgrade.exec(`ALTER TABLE raven_cat_ai_schedules ADD COLUMN next_follow_up_minutes INTEGER CHECK (next_follow_up_minutes IS NULL OR next_follow_up_minutes BETWEEN 2 AND 43200);
  UPDATE raven_cat_ai_schedules SET next_follow_up_minutes=30 WHERE schedule_id='schedule-proof';
  PRAGMA user_version=200;`);
 const raw200=createSqliteExecutor(upgrade);
 await assert.rejects(bootstrapSqlite({...raw200,execAsync:async sql=>{
  if(sql.includes('PRAGMA user_version ='))throw new Error('续轮列清理提交失败');
  return raw200.execAsync(sql);
 }}),/续轮列清理提交失败/);
 assert.equal(upgrade.prepare('PRAGMA user_version').get().user_version,200);
 assert.equal(upgrade.prepare('PRAGMA table_info(raven_cat_ai_schedules)').all().some(col=>col.name==='next_follow_up_minutes'),true);
 await bootstrapSqlite(raw200);
 assert.equal(upgrade.prepare('PRAGMA user_version').get().user_version,DATABASE_SCHEMA_VERSION);
 assert.equal(upgrade.prepare('PRAGMA table_info(raven_cat_ai_schedules)').all().some(col=>col.name==='next_follow_up_minutes'),false);
 assert.equal(upgrade.prepare("SELECT summary FROM raven_cat_ai_schedules WHERE schedule_id='schedule-proof'").get().summary,'保留日程');
 assert.deepEqual(structure(upgrade),schema);
 check(upgrade);upgrade.close();
}
// 201 → 202：来源跨多代续轮还原，既有时间和普通日程来源保留。
{
 const upgrade = create();
 const raw201 = createSqliteExecutor(upgrade);
 await bootstrapSqlite(raw201);
 seed(upgrade);
 upgrade.exec(`ALTER TABLE raven_cat_ai_schedules DROP COLUMN longing_follow_up;
  ALTER TABLE raven_cat_longing_runs DROP COLUMN follow_up_stopped;
  PRAGMA user_version=201;
  INSERT INTO raven_cat_longing_runs(run_id,ai_id,session_id,started_at,ended_at,status,summary,reply_revision)
    VALUES ('longing-proof','ai-proof','direct-proof','2026-10-10T12:00:00.000Z','2026-10-10T12:01:00.000Z','completed','思念',0);
  INSERT INTO raven_cat_ai_schedules(schedule_id,owner_ai_id,remind_at,summary,details,trigger_kind,status,claimed_by_run_id,
    claimed_at,consumed_at,completion_disposition,created_at,updated_at)
    VALUES ('unanswered:longing-proof','ai-proof','2026-10-10T12:10:00.000Z','思念续轮','背景','unanswered','consumed','follow-proof',
      '2026-10-10T12:10:00.000Z','2026-10-10T12:11:00.000Z','agent_terminal','2026-10-10T12:01:00.000Z','2026-10-10T12:11:00.000Z');
  INSERT INTO raven_cat_ai_schedules(schedule_id,owner_ai_id,remind_at,summary,details,trigger_kind,status,created_at,updated_at)
    VALUES ('unanswered:follow-proof','ai-proof','2026-10-10T18:00:00.000Z','下一次思念续轮','背景','unanswered','scheduled',
      '2026-10-10T12:11:00.000Z','2026-10-10T12:11:00.000Z'),
    ('unanswered:schedule-proof','ai-proof','2026-10-10T13:00:00.000Z','日程续轮','背景','unanswered','scheduled',
      '2026-10-10T12:11:00.000Z','2026-10-10T12:11:00.000Z');`);
 await bootstrapSqlite(raw201);
 const followUps = upgrade.prepare(`SELECT schedule_id, longing_follow_up, remind_at FROM raven_cat_ai_schedules
  WHERE trigger_kind='unanswered' ORDER BY remind_at`).all().map(row => Object.values(row));
 assert.deepEqual(followUps, [
  ['unanswered:longing-proof', 1, '2026-10-10T12:10:00.000Z'],
  ['unanswered:schedule-proof', 0, '2026-10-10T13:00:00.000Z'],
  ['unanswered:follow-proof', 1, '2026-10-10T18:00:00.000Z'],
 ]);
 assert.deepEqual(structure(upgrade), schema);
 check(upgrade); upgrade.close();
}
// 202 → 203：thinking_mode 三态列按旧 disable_thinking 回填，结构、约束、幂等、原子性与备份契约。
assert.ok(DATABASE_SCHEMA_VERSION >= 203);
const make202 = async () => {
 const legacy = create();
 await bootstrapSqlite(createSqliteExecutor(legacy));
 legacy.exec(`INSERT INTO ai_assistants(id,agent_id,name,model,disable_thinking,reasoning_effort,temperature,top_p,max_tokens,max_tokens_field,system_prompt,enable_tools,private_context_primary_limit,deleted_at,created_at,updated_at) VALUES
  ('m1-on','actor-m1-on','开启角色','kimi-k3',0,'high',0.42,0.8,1234,'max_tokens','合成提示词-0',1,17,NULL,'2026-12-01T00:00:00.000Z','2026-12-02T00:00:00.000Z'),
  ('m1-off','actor-m1-off','关闭角色','deepseek-chat',1,'max',0.9,0.95,4321,'max_completion_tokens','合成提示词-1',0,29,NULL,'2026-12-03T00:00:00.000Z','2026-12-04T00:00:00.000Z'),
  ('m1-trash-on','actor-m1-trash-on','回收开启','qwen3-32b',0,'low',0.55,0.7,777,'max_tokens','回收提示词-0',1,11,'2026-12-05T08:00:00.000Z','2026-12-05T00:00:00.000Z','2026-12-05T01:00:00.000Z'),
  ('m1-trash-off','actor-m1-trash-off','回收关闭','glm-5.2',1,'medium',1.1,0.6,888,'max_tokens','回收提示词-1',0,13,'2026-12-06T08:00:00.000Z','2026-12-06T00:00:00.000Z','2026-12-06T01:00:00.000Z');
  ALTER TABLE ai_assistants DROP COLUMN thinking_mode;
  PRAGMA user_version=202;`);
 return legacy;
};
const thinkingRows = db => db.prepare("SELECT * FROM ai_assistants WHERE id LIKE 'm1-%' ORDER BY id").all().map(row => ({ ...row }));
// (M1) 真实 202 结构升级：0→'on'、1→'off'、回收站行回填且其余字段原样保留。
let thinkingUpgradeStructure;
{
 const upgrade = await make202();
 assert.equal(upgrade.prepare('PRAGMA user_version').get().user_version, 202);
 assert.equal(upgrade.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('ai_assistants') WHERE name='thinking_mode'").get().n, 0);
 const before = thinkingRows(upgrade);
 await bootstrapSqlite(createSqliteExecutor(upgrade));
 assert.equal(upgrade.prepare('PRAGMA user_version').get().user_version, DATABASE_SCHEMA_VERSION);
 const after = thinkingRows(upgrade);
 assert.deepEqual(after.map(({ thinking_mode: _thinkingMode, ...row }) => row), before, '升级不改动思考映射之外的任何列');
 const modes = Object.fromEntries(after.map(row => [row.id, row.thinking_mode]));
 assert.deepEqual(modes, { 'm1-on': 'on', 'm1-off': 'off', 'm1-trash-on': 'on', 'm1-trash-off': 'off' });
 assert.deepEqual(after.filter(row => row.deleted_at !== null).map(row => [row.id, row.deleted_at]), [
  ['m1-trash-off', '2026-12-06T08:00:00.000Z'], ['m1-trash-on', '2026-12-05T08:00:00.000Z'],
 ], '回收站行保留 deleted_at');
 thinkingUpgradeStructure = structure(upgrade);
 assert.deepEqual(thinkingUpgradeStructure, schema, '202 升级库与当前新建库全表结构一致');
 check(upgrade); upgrade.close();
}
// (M2) 空库直接建到当前基线、与升级库结构逐列一致，且三态 CHECK 与 NOT NULL 生效。
{
 const emptyFresh = create();
 await bootstrapSqlite(createSqliteExecutor(emptyFresh));
 assert.equal(emptyFresh.prepare('PRAGMA user_version').get().user_version, DATABASE_SCHEMA_VERSION);
 assert.deepEqual(structure(emptyFresh), thinkingUpgradeStructure, '空库新建与 202 升级全表结构逐列一致');
 for (const mode of ['default', 'on', 'off']) {
  emptyFresh.prepare('INSERT INTO ai_assistants(id,agent_id,name,model,thinking_mode,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
   .run(`m2-${mode}`, `actor-m2-${mode}`, `模式${mode}`, 'm2-model', mode, 't', 't');
 }
 for (const invalid of ['enabled', '']) {
  assert.throws(() => emptyFresh.prepare('INSERT INTO ai_assistants(id,agent_id,name,model,thinking_mode,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
   .run(`m2-bad-${invalid}`, `actor-bad-${invalid}`, '非法', 'm2-model', invalid, 't', 't'), /CHECK/u);
 }
 assert.throws(() => emptyFresh.prepare('INSERT INTO ai_assistants(id,agent_id,name,model,thinking_mode,created_at,updated_at) VALUES (?,?,?,?,NULL,?,?)')
  .run('m2-null', 'actor-m2-null', '空值', 'm2-model', 't', 't'), /NOT NULL/u);
 emptyFresh.close();
}
// (M3) 临时文件库关闭重开 + 重复 bootstrap 幂等：后续改为 'default' 或 'off' 不被重置。
{
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravencat-203-reopen-'));
 const file = path.join(dir, 'thinking.db');
 let fileDb = new DatabaseSync(file);
 try {
  fileDb.exec('PRAGMA foreign_keys=ON');
  await bootstrapSqlite(createSqliteExecutor(fileDb));
  fileDb.exec(`INSERT INTO ai_assistants(id,agent_id,name,model,thinking_mode,disable_thinking,created_at,updated_at) VALUES
   ('persist-default','actor-persist-default','默认档','m3-model','default',0,'t','t'),
   ('persist-off','actor-persist-off','关闭档','m3-model','off',1,'t','t');`);
  fileDb.close();
  fileDb = new DatabaseSync(file);
  fileDb.exec('PRAGMA foreign_keys=ON');
  await bootstrapSqlite(createSqliteExecutor(fileDb));
  await bootstrapSqlite(createSqliteExecutor(fileDb));
  assert.equal(fileDb.prepare('PRAGMA user_version').get().user_version, DATABASE_SCHEMA_VERSION);
  assert.deepEqual(fileDb.prepare("SELECT id, thinking_mode, disable_thinking FROM ai_assistants WHERE id LIKE 'persist-%' ORDER BY id").all()
   .map(row => [row.id, row.thinking_mode, row.disable_thinking]), [['persist-default', 'default', 0], ['persist-off', 'off', 1]]);
  check(fileDb);
 } finally {
  fileDb.close();
  fs.rmSync(dir, { recursive: true, force: true });
 }
}
// (M7) 在 PRAGMA user_version 写入前注入失败：新增列、回填与版本号一起回滚，撤销故障后重跑成功。
{
 const upgrade = await make202();
 const raw202 = createSqliteExecutor(upgrade);
 const beforeRows = thinkingRows(upgrade);
 const beforeStructure = structure(upgrade);
 await assert.rejects(bootstrapSqlite({ ...raw202, execAsync: async sql => {
  if (sql.includes('PRAGMA user_version =')) throw new Error('三态思考迁移提交失败');
  return raw202.execAsync(sql);
 } }), /三态思考迁移提交失败/);
 assert.equal(upgrade.prepare('PRAGMA user_version').get().user_version, 202);
 assert.equal(upgrade.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('ai_assistants') WHERE name='thinking_mode'").get().n, 0, '回滚后无残留 thinking_mode 列');
 assert.deepEqual(thinkingRows(upgrade), beforeRows, '回滚后业务数据无损');
 assert.deepEqual(structure(upgrade), beforeStructure);
 await bootstrapSqlite(raw202);
 assert.equal(upgrade.prepare('PRAGMA user_version').get().user_version, DATABASE_SCHEMA_VERSION);
 assert.deepEqual(thinkingRows(upgrade).map(row => [row.id, row.thinking_mode]), [
  ['m1-off', 'off'], ['m1-on', 'on'], ['m1-trash-off', 'off'], ['m1-trash-on', 'on'],
 ]);
 assert.deepEqual(structure(upgrade), schema);
 check(upgrade); upgrade.close();
}
// (M8) 备份契约版本保持 1；202 旧快照文件冷启动 bootstrap 升级到 203 后映射准确。
{
 const { DATABASE_BACKUP_CONTRACT_VERSION } = loadTypeScriptModule('src/platform/persistence/sqlite/backupSnapshot.ts', {
  'expo-file-system/legacy': {}, '../runtime': { databaseCoordinator: {} },
 });
 assert.equal(DATABASE_BACKUP_CONTRACT_VERSION, 1);
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravencat-203-snapshot-'));
 const snapshotFile = path.join(dir, 'snapshot-202.db');
 try {
  let snapshot = new DatabaseSync(snapshotFile);
  snapshot.exec('PRAGMA foreign_keys=ON');
  await bootstrapSqlite(createSqliteExecutor(snapshot));
  snapshot.exec(`INSERT INTO ai_assistants(id,agent_id,name,model,disable_thinking,reasoning_effort,created_at,updated_at) VALUES
   ('m8-on','actor-m8-on','快照开启','m8-model',0,'high','t','t'),
   ('m8-off','actor-m8-off','快照关闭','m8-model',1,'max','t','t');
   ALTER TABLE ai_assistants DROP COLUMN thinking_mode;
   PRAGMA user_version=202;`);
  snapshot.close();
  snapshot = new DatabaseSync(snapshotFile);
  snapshot.exec('PRAGMA foreign_keys=ON');
  await bootstrapSqlite(createSqliteExecutor(snapshot));
  assert.equal(snapshot.prepare('PRAGMA user_version').get().user_version, DATABASE_SCHEMA_VERSION);
  assert.deepEqual({ ...snapshot.prepare("SELECT thinking_mode, reasoning_effort FROM ai_assistants WHERE id='m8-on'").get() },
   { thinking_mode: 'on', reasoning_effort: 'high' });
  assert.deepEqual({ ...snapshot.prepare("SELECT thinking_mode, reasoning_effort FROM ai_assistants WHERE id='m8-off'").get() },
   { thinking_mode: 'off', reasoning_effort: 'max' });
  check(snapshot);
  snapshot.close();
 } finally {
  fs.rmSync(dir, { recursive: true, force: true });
 }
}
// 203 → 204：用未读部分索引替换失效的 idx_messages_unread_lookup，并补充展示项未读索引。
{
 assert.ok(DATABASE_SCHEMA_VERSION >= 204);
 const upgrade = create();
 await bootstrapSqlite(createSqliteExecutor(upgrade));
 seed(upgrade);
 upgrade.exec(`
  DROP INDEX idx_messages_unread_assistant;
  DROP INDEX idx_chat_turn_display_unpersisted_unread;
  CREATE INDEX idx_messages_unread_lookup ON messages(session_id, sender_type, is_me, is_read);
  PRAGMA user_version = 203;
 `);
 const beforeData = data(upgrade);
 await bootstrapSqlite(createSqliteExecutor(upgrade));
 assert.equal(upgrade.prepare('PRAGMA user_version').get().user_version, DATABASE_SCHEMA_VERSION);
 assert.deepEqual(data(upgrade), beforeData, '203 → 204 索引升级不改写任何业务行');
 assert.deepEqual(structure(upgrade), schema, '203 升级后全库结构与新库一致');
 check(upgrade); upgrade.close();
}
// 204 → 205：清理非开放展示态的失败/取消/取代重写回合未绑定残片，保留其他残片与已绑定展示行，失败整笔回滚。
{
 const upgrade = create();
 await bootstrapSqlite(createSqliteExecutor(upgrade));
 seed(upgrade);
 const stamp = '2026-12-20T00:00:00.000Z';
 const insertRun = upgrade.prepare(`INSERT INTO conversation_turn_runs
  (run_id,session_id,kind,reply_cursor_at_claim,input_high_watermark,revision_at_claim,status,created_at)
  VALUES (?, 'direct-proof', ?, 0, 41, 1, ?, ?)`);
 const insertPresentation = upgrade.prepare(`INSERT INTO chat_turn_presentations(run_id, session_id, state, updated_at)
  VALUES (?, 'direct-proof', ?, ?)`);
 const cases = [
  ['regen-failed', 'regenerate', 'failed', 'interrupted', true],
  ['regen-cancelled', 'regenerate', 'cancelled', 'interrupted', true],
  ['regen-superseded', 'regenerate', 'superseded', 'interrupted', true],
  ['regen-failed-open', 'regenerate', 'failed', 'open', false],
  ['reply-failed', 'user_reply', 'failed', 'interrupted', false],
  ['regen-active', 'regenerate', 'active', 'open', false],
 ];
 for (const [runId, kind, status, presentationState] of cases) {
  insertRun.run(runId, kind, status, stamp);
  insertPresentation.run(runId, presentationState, stamp);
  upgrade.prepare(`INSERT INTO chat_turn_display_items(run_id, identity, version, snapshot_json, shown_version, shown_json)
   VALUES (?, ?, 1, '{}', 1, '{}')`).run(runId, `${runId}-unbound`);
 }
 const boundMessageId = Number(upgrade.prepare(`INSERT INTO messages(session_id, text, is_me, sender_type, created_at)
  VALUES ('direct-proof', '已绑定正文', 0, 'assistant', ?)`).run(stamp).lastInsertRowid);
 upgrade.prepare(`INSERT INTO chat_turn_display_items(run_id, identity, version, snapshot_json, message_id)
  VALUES ('regen-failed', 'regen-failed-bound', 1, '{}', ?)`).run(boundMessageId);
 upgrade.exec('PRAGMA user_version = 204;');
 const unboundIds = () => upgrade.prepare('SELECT identity FROM chat_turn_display_items WHERE message_id IS NULL ORDER BY identity')
  .all().map(row => row.identity);
 const beforeUnbound = unboundIds();
 const raw = createSqliteExecutor(upgrade);
 await assert.rejects(bootstrapSqlite({ ...raw, execAsync: async sql => {
  if (sql.includes('PRAGMA user_version =')) throw new Error('重写残片清理提交失败');
  return raw.execAsync(sql);
 } }), /重写残片清理提交失败/);
 assert.equal(upgrade.prepare('PRAGMA user_version').get().user_version, 204);
 assert.deepEqual(unboundIds(), beforeUnbound, '迁移失败回滚不留下部分删除');
 await bootstrapSqlite(raw);
 assert.equal(upgrade.prepare('PRAGMA user_version').get().user_version, DATABASE_SCHEMA_VERSION);
 assert.deepEqual(unboundIds(), ['regen-active-unbound', 'regen-failed-open-unbound', 'reply-failed-unbound']);
 assert.ok(upgrade.prepare("SELECT 1 FROM chat_turn_display_items WHERE identity = 'regen-failed-bound'").get(), '已绑定展示行保留');
 assert.deepEqual(structure(upgrade), schema);
 await bootstrapSqlite(raw);
 assert.deepEqual(unboundIds(), ['regen-active-unbound', 'regen-failed-open-unbound', 'reply-failed-unbound'], '重复初始化幂等');
 check(upgrade); upgrade.close();
}
// 旧连接与直填角色升级后均无预置覆盖，原有思考偏好保留。
{
 const upgrade = create();
 const io = createSqliteExecutor(upgrade);
 await bootstrapSqlite(io);
 seed(upgrade);
 upgrade.exec(`ALTER TABLE ai_assistants DROP COLUMN thinking_policies_json;
 ALTER TABLE model_service_configs DROP COLUMN thinking_policies_json;
 UPDATE ai_assistants SET thinking_mode='default'; PRAGMA user_version=205;`);
 await bootstrapSqlite(io);
 assert.equal(upgrade.prepare('PRAGMA user_version').get().user_version, DATABASE_SCHEMA_VERSION);
 assert.equal(upgrade.prepare("SELECT count(*) n FROM ai_assistants WHERE thinking_policies_json IS NOT NULL OR thinking_mode <> 'default'").get().n, 0);
 assert.equal(upgrade.prepare('SELECT count(*) n FROM model_service_configs WHERE thinking_policies_json IS NOT NULL').get().n, 0);
 assert.deepEqual(structure(upgrade), schema);
 check(upgrade); upgrade.close();
}
const failed=create();const raw=createSqliteExecutor(failed);
await assert.rejects(bootstrapSqlite({...raw,execAsync:async sql=>{
 if(sql.includes('CREATE UNIQUE INDEX'))throw new Error('注入索引失败');
 return raw.execAsync(sql);
}}),/注入索引失败/);
assert.equal(tables(failed).length,0);assert.equal(failed.prepare('PRAGMA user_version').get().user_version,0);
await bootstrapSqlite(raw);check(failed);
// 升级事务失败保留原库、版本、孤立授权；恢复启动门可按原错误回滚文件。
removeNicknameSchema(db);installLegacyTriggers(db,108);db.exec('PRAGMA foreign_keys=OFF;');
db.exec("INSERT INTO mcp_server_assistants VALUES ('deleted-service','ai-proof')");db.exec('PRAGMA foreign_keys=ON;');
const beforeFailed=data(db), upgradeRaw=createSqliteExecutor(db);
await assert.rejects(bootstrapSqlite({...upgradeRaw,execAsync:async sql=>{
 if(sql.includes('PRAGMA user_version ='))throw new Error('注入版本提交失败');
 return upgradeRaw.execAsync(sql);
}}),/注入版本提交失败/);
assert.deepEqual(data(db),beforeFailed);assert.equal(db.prepare('PRAGMA user_version').get().user_version,108);
await bootstrapSqlite(upgradeRaw);check(db);
// 不支持的旧开发结构和未来版本在任何写入前失败。
const unsupported=create();removeServiceSchema(unsupported);unsupported.exec('CREATE TABLE development_only (id TEXT); PRAGMA user_version=108;');
const original=structure(unsupported);
await assert.rejects(bootstrapSqlite(createSqliteExecutor(unsupported)),/开发版本/);assert.deepEqual(structure(unsupported),original);
unsupported.exec('PRAGMA user_version=105');
await assert.rejects(bootstrapSqlite(createSqliteExecutor(unsupported)),/数据库版本 105 不受当前版本支持/);
assert.deepEqual(structure(unsupported),original);
assert.equal(unsupported.prepare('PRAGMA user_version').get().user_version,105);
unsupported.exec(`PRAGMA user_version=${DATABASE_SCHEMA_VERSION+1}`);await assert.rejects(bootstrapSqlite(createSqliteExecutor(unsupported)),/不受当前版本支持/);
// 恢复出厂保留schema/version并清空所有应用表，随后正常启动补回默认记录。
failed.exec('PRAGMA foreign_keys=OFF;');for(const table of tables(failed))failed.exec(`DELETE FROM "${table}"`);failed.exec('PRAGMA foreign_keys=ON;');
await bootstrapSqlite(createSqliteExecutor(failed));
for(const name of ['user_profile','host_ai_relationship_state','memory_model_settings','memory_v3_state','speech_recognition_settings','translation_settings','model_service_settings'])assert.equal(failed.prepare(`SELECT COUNT(*) c FROM ${name}`).get().c,1);
check(failed);
for(const database of [db,failed,unsupported])database.close();
console.log('数据库基线验证通过：新建库、当前公开版升级、正文/向量/摘要/授权保留、版本原子性、幂等、恢复出厂和外键完整性');
