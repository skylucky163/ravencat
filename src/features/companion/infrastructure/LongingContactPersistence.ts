import type { DatabaseTransactionExecutor } from '@platform/persistence';

/** 只记录已发生的真实联系；迟到收口不能覆盖更新的联系。 */
export async function recordLongingContact(tx: DatabaseTransactionExecutor, sessionId: string, at: string) {
  await tx.runAsync(`INSERT INTO raven_cat_longing_contacts(session_id,contact_at)
    SELECT ?,? WHERE EXISTS (SELECT 1 FROM raven_cat_longing_settings WHERE enabled=1)
      AND NOT EXISTS (SELECT 1 FROM raven_cat_longing_profiles WHERE ai_id=(SELECT ai_assistant_id FROM sessions WHERE id=?)
        AND json_extract(preferences,'$.disabled') IS 1)
    ON CONFLICT(session_id) DO UPDATE SET contact_at=excluded.contact_at
    WHERE julianday(excluded.contact_at)>julianday(raven_cat_longing_contacts.contact_at)`, [sessionId, at, sessionId]);
}
