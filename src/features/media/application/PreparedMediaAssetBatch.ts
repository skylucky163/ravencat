import type { DatabaseTransactionExecutor } from '@platform/persistence';

import type { MediaAsset } from '../domain/MediaAsset';
import type { MediaAssetCatalog, MediaAssetReuseSnapshot } from './MediaAssetCatalog';
import {
  prepareMediaAssetFile,
  type CreateMediaAssetInput,
  type MediaAssetPreparationDependencies,
  type PreparedMediaAssetFile,
} from './CreateMediaAsset';

// 只有批次可以接管文件，外部只持有预览地址和释放权。
const borrowSource = Symbol('borrowSource');
type BatchEntry = PreparedMediaAssetFile & { finishBorrow?: (adopted: boolean) => void };

/** 草稿拥有这份文件，一次只能交给一个批次。回滚后可重发，只有新建资产才永久接管文件。 */
export class PreparedMediaAssetSource {
  private state: 'available' | 'borrowed' | 'committed' | 'released' = 'available';

  constructor(private readonly file: PreparedMediaAssetFile) {}

  get localUri(): string { return this.file.prepared.localUri; }

  [borrowSource](): BatchEntry {
    if (this.state !== 'available') throw new Error('媒体草稿已提交或正在使用');
    this.state = 'borrowed';
    return {
      ...this.file,
      finishBorrow: adopted => { this.state = adopted ? 'committed' : 'available'; },
    };
  }

  async release(): Promise<void> {
    if (this.state === 'borrowed') throw new Error('发送结束前不能释放媒体草稿');
    if (this.state !== 'available') return;
    this.state = 'released';
    await this.file.writer.delete(this.file.prepared.storageKey);
  }
}

export type MediaAssetBatchInput = CreateMediaAssetInput | PreparedMediaAssetSource;

export interface PreparedMediaAssetBatchCommitEntry {
  asset: MediaAsset;
  reused: boolean;
}

export interface PreparedMediaAssetBatchCommitResult {
  entries: readonly PreparedMediaAssetBatchCommitEntry[];
  assets: readonly MediaAsset[];
}

/**
 * batch 的生命周期只由调用方声明的“事务最终结果”推进，不由 batch 自己猜测：
 *
 * - open             尚未进入 catalog 事务；此时丢弃一定安全。
 * - staged           已在事务内写入 catalog 行，但事务最终结果尚未声明。
 * - committed       调用方已声明事务提交成功，只剩下复用 entry 的清理。
 * - finalized       提交后清理完成，不再持有任何待处理的 backing。
 * - discarded       事务未提交，批次自有文件已删除，借用的草稿已归还。
 *
 * 关键不变量：staged 是唯一“事务结果未知”的状态，此时删除任何 backing 都可能删掉
 * 已提交 MediaAsset 正在使用的文件（reused=false 时 catalog 行就指向这次准备的 key）。
 * 因此 staged 之后只接受两个显式方法声明结果，绝不接受含糊的删除。
 */
type PreparedMediaAssetBatchState =
  | 'open'
  | 'staged'
  | 'committed'
  | 'finalized'
  | 'discarded';

/**
 * 准备阶段产生的 backing 由这个对象持有，直到事务提交或回滚路径明确结束。
 * commitInTransaction 只执行 catalog SQL；文件清理只能在事务边界外发生。
 */
export class PreparedMediaAssetBatch {
  private state: PreparedMediaAssetBatchState = 'open';
  private committedEntries: readonly PreparedMediaAssetBatchCommitEntry[] | null = null;
  private readonly settledEntryIndexes = new Set<number>();

  constructor(
    private readonly catalog: MediaAssetCatalog,
    private readonly entries: readonly BatchEntry[],
    private readonly reuse: readonly MediaAssetReuseSnapshot[],
  ) {}

  get size(): number {
    return this.entries.length;
  }

  async commitInTransaction(
    transaction: DatabaseTransactionExecutor,
  ): Promise<PreparedMediaAssetBatchCommitResult> {
    if (this.state !== 'open' || this.committedEntries) {
      throw new Error('PreparedMediaAssetBatch 只能提交一次，且必须处于 open 状态');
    }

    const committedEntries: PreparedMediaAssetBatchCommitEntry[] = [];
    for (const [index, entry] of this.entries.entries()) {
      const reuse = this.reuse[index];
      const selected = await this.catalog.selectOrCreateInTransaction(
        transaction,
        entry.asset,
        // 同一 batch 中刚写入的资产来自仍受 reservation 保护的已准备文件。
        { available: [...reuse.available, ...committedEntries.map((selected) => selected.asset)], missing: reuse.missing },
      );
      committedEntries.push(selected);
    }

    this.committedEntries = committedEntries;
    // 进入 staged：catalog 行已经写入，但事务可能提交也可能回滚，此时不允许删除任何 backing。
    this.state = 'staged';
    return {
      entries: committedEntries,
      assets: committedEntries.map((entry) => entry.asset),
    };
  }

  /**
   * 外层事务成功后调用。只有 catalog 复用了既有 asset 的 entry 才能删除新准备的 backing。
   * 删除失败时保留 committed 状态，后续重复调用只重试尚未删除的 entry。
   */
  async finalizeAfterCommit(): Promise<void> {
    if (this.state === 'finalized') {
      return;
    }
    if (this.state === 'discarded') {
      throw new Error('PreparedMediaAssetBatch 已 discard，不能再 finalize');
    }
    if (this.state === 'open') {
      throw new Error('PreparedMediaAssetBatch 必须先在事务内 commit');
    }
    const committedEntries = this.committedEntries;
    if (!committedEntries) {
      throw new Error('PreparedMediaAssetBatch 缺少事务内提交结果');
    }

    // 调用方已经声明事务提交成功；此后只允许继续重试清理，不再允许回滚语义的删除。
    this.state = 'committed';
    await this.settleEntries(committedEntries);
    this.state = 'finalized';
  }

  /**
   * 尚未进入 catalog 事务就取消时调用（例如准备阶段自身失败）。
   *
   * 一旦 commitInTransaction 执行过（staged），本方法直接抛错：batch 无法知道事务
   * 最终提交还是回滚，此时删除会删掉已提交 MediaAsset 正在使用的 backing。调用方
   * 必须显式声明事务结果，改用 finalizeAfterCommit() 或 discardAfterRollback()。
   */
  async discard(): Promise<void> {
    if (this.state === 'discarded') {
      return;
    }
    if (this.state !== 'open') {
      throw new Error(
        'PreparedMediaAssetBatch 已进入事务提交阶段，必须显式声明事务结果：'
        + '提交成功用 finalizeAfterCommit()，未提交用 discardAfterRollback()',
      );
    }

    await this.settleEntries(null);
    this.state = 'discarded';
  }

  /**
   * 调用方已确认外层事务没有提交（回滚、fence 失败或放弃提交）时调用。
   */
  async discardAfterRollback(): Promise<void> {
    if (this.state === 'discarded') {
      return;
    }
    if (this.state === 'committed' || this.state === 'finalized') {
      throw new Error('PreparedMediaAssetBatch 已进入提交后阶段，不能按回滚清理');
    }

    await this.settleEntries(null);
    this.state = 'discarded';
  }

  /** 回滚或去重后只清理批次自有的文件，草稿还可能被预览或用于重发。 */
  private async settleEntries(committed: readonly PreparedMediaAssetBatchCommitEntry[] | null): Promise<void> {
    const cleanupErrors: unknown[] = [];
    for (const [index, entry] of this.entries.entries()) {
      if (this.settledEntryIndexes.has(index)) continue;
      const adopted = committed !== null && !committed[index].reused;
      try {
        if (adopted) entry.writer.commitPrepared(entry.prepared.storageKey);
        else if (!entry.finishBorrow) await entry.writer.delete(entry.prepared.storageKey);
        entry.finishBorrow?.(adopted);
        this.settledEntryIndexes.add(index);
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        cleanupErrors,
        committed ? 'MediaAsset prepared backing 提交后清理失败' : 'MediaAsset prepared backing 回滚清理失败',
      );
    }
  }
}

/** Host 装配的准备 use case；每个 backing 都在事务外 prepare/inspect。 */
export class PrepareMediaAssetBatch {
  constructor(private readonly dependencies: MediaAssetPreparationDependencies) {}

  async prepareSource(input: CreateMediaAssetInput): Promise<PreparedMediaAssetSource> {
    return new PreparedMediaAssetSource(await prepareMediaAssetFile(this.dependencies, input));
  }

  async execute(
    inputs: readonly MediaAssetBatchInput[],
  ): Promise<PreparedMediaAssetBatch> {
    const entries: BatchEntry[] = [];
    const reuse: MediaAssetReuseSnapshot[] = [];
    const { catalog, backings } = this.dependencies;

    try {
      for (const input of inputs) {
        const entry = input instanceof PreparedMediaAssetSource
          ? input[borrowSource]()
          : await prepareMediaAssetFile(this.dependencies, input);
        entries.push(entry);
        reuse.push(await catalog.inspectReuseCandidates(entry.asset, backings));
      }
    } catch (error) {
      const preparedBatch = new PreparedMediaAssetBatch(catalog, entries, reuse);
      try {
        await preparedBatch.discard();
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          'MediaAsset prepared batch 准备失败且回滚清理失败',
        );
      }
      throw error;
    }

    return new PreparedMediaAssetBatch(catalog, entries, reuse);
  }
}
