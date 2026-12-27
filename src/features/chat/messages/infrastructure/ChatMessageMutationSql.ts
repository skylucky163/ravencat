/** 消息变更在原事务内撤销重写资格；普通回复的 owner 不受手动编辑影响。 */
import type { DatabaseTransactionExecutor } from '@platform/persistence';

type InterruptRegenerationPresentation = (
  transaction: DatabaseTransactionExecutor,
  sessionId: string,
  reason: string,
  runId: string,
) => Promise<void>;

let interruptRegenerationPresentation: InterruptRegenerationPresentation | undefined;

/** 由回合仓储注册同库事务内的展示封存；保持 messages 不反向静态依赖 reply，避免循环依赖。 */
export function configureRegenerationPresentationInterrupt(handler: InterruptRegenerationPresentation): void {
  interruptRegenerationPresentation = handler;
}

export async function cancelRegenerationInTransaction(
  transaction: DatabaseTransactionExecutor,
  sessionId: string,
  options?: { skipSealForRunIds?: ReadonlySet<string> },
): Promise<void> {
  const now = new Date().toISOString();
  const active = await transaction.getFirstAsync<{ run_id: string; regeneration_source_run_id: string | null }>(
    `SELECT r.run_id, r.regeneration_source_run_id FROM conversation_turn_state s
     JOIN conversation_turn_runs r ON r.run_id = s.active_run_id
     WHERE s.session_id = ? AND s.active_run_kind = 'regenerate'`,
    [sessionId],
  );
  if (active) {
    // 必须在 run 仍为 active、active_run_id 尚未清空时收口，中断封存才能按已交付正文转正并归入历史版本。
    const sourceDeleted = Boolean(
      active.regeneration_source_run_id && options?.skipSealForRunIds?.has(active.regeneration_source_run_id),
    );
    const original = !sourceDeleted && active.regeneration_source_run_id ? await transaction.getFirstAsync<{ id: number }>(
      'SELECT id FROM messages WHERE turn_run_id = ? AND turn_item_index IS NOT NULL LIMIT 1',
      [active.regeneration_source_run_id],
    ) : null;
    if (original && interruptRegenerationPresentation) {
      await interruptRegenerationPresentation(transaction, sessionId, 'history_changed', active.run_id);
    }
    // 无论是否走转正（原回复已删或尚未注册回调），展示状态都必须离开 open，避免会话被永久锁死或继续写入草稿。
    await transaction.runAsync(
      `UPDATE chat_turn_presentations SET state = 'interrupted', reason = 'history_changed', updated_at = ?
       WHERE run_id = ? AND state = 'open'`,
      [now, active.run_id],
    );
    // 未交付正文或原回复已删时直接清理未绑定展示项；已转正场景也只余未展示草稿，不留下孤儿过程卡。
    await transaction.runAsync('DELETE FROM chat_turn_display_items WHERE run_id = ? AND message_id IS NULL', [active.run_id]);
  }
  await transaction.runAsync(
    `UPDATE conversation_turn_runs SET status = 'cancelled', terminal_reason = 'history_changed', terminal_at = ?
     WHERE run_id = (SELECT active_run_id FROM conversation_turn_state
       WHERE session_id = ? AND active_run_kind = 'regenerate') AND status = 'active'`,
    [now, sessionId],
  );
  await transaction.runAsync(
    `UPDATE conversation_turn_state SET active_run_id = NULL, active_run_kind = NULL,
       revision = revision + 1, updated_at = ? WHERE session_id = ? AND active_run_kind = 'regenerate'`,
    [now, sessionId],
  );
  await transaction.runAsync('DELETE FROM chat_regeneration_requests WHERE session_id = ?', [sessionId]);
}
