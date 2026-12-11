import type { DatabaseTransactionExecutor } from '@platform/persistence';
import type { CallDirection } from './CallSession';

/** 行不存在时使用该角色的默认通话背景。 */
export interface CallBackgroundSelection {
  mediaAssetId: string | null;
  revision: number;
}

export interface CallBackgroundRepository {
  get(assistantId: string): Promise<CallBackgroundSelection | null>;
  commit(transaction: DatabaseTransactionExecutor, assistantId: string, expectedRevision: number | null, mediaAssetId: string | null): Promise<CallBackgroundSelection>;
  getLegacyMigration(): Promise<{ hasUnassignedRoles: boolean } | null>;
  completeLegacyMigration(transaction: DatabaseTransactionExecutor, mediaAssetId: string | null): Promise<void>;
}

export interface CallRingtoneSelection {
  mediaAssetId: string | null;
  fileName: string | null;
  revision: number;
}

export interface CallRingtoneRepository {
  get(assistantId: string, direction: CallDirection): Promise<CallRingtoneSelection | null>;
  commit(transaction: DatabaseTransactionExecutor, assistantId: string, direction: CallDirection,
    expectedRevision: number | null, mediaAssetId: string | null, fileName: string | null): Promise<void>;
}
