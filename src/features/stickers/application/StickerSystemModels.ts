/** Sticker System 业务级模型选择的查询与命令。 */

import type {
  StickerCapability,
  StickerModelConfigRef,
  StickerModelRequirementKind,
  StickerModelSelection,
  StickerSystemConfig,
} from '../domain/StickerSystemConfig';
import {
  evaluateStickerModelConfig,
  evaluateStickerModelSelection,
  StickerCapabilityDisabledError,
} from '../domain/StickerSystemConfig';
import type { StickerEmbeddingModelContext } from '../domain/StickerRepository';
import { emitStickerAnnotationPending, emitStickerRecognitionChanged, subscribeStickerRecognitionChanged } from './StickerAnnotationPendingSignal';
import { getStickersRuntimeDependencies } from './StickerRuntime';
import { emitStickerProcessingChanged } from './StickerProcessingSignal';
import { emitStickerAnnotationChanged } from './StickerAnnotationChangedSignal';
import { emitStickerVectorizationChanged, subscribeStickerVectorizationChanged } from './StickerEmbeddingPendingSignal';
import { throwIfAbortSignalAborted } from '@shared/runtime/abortSignal';

export async function getStickerSystemConfig(): Promise<StickerSystemConfig> {
  const runtime = getStickersRuntimeDependencies();
  const stored = await runtime.repository.getStickerSystemConfig();
  return (
    stored ?? {
      recognitionEnabled: false,
      vectorizationEnabled: false,
      recognitionModelConfigId: null,
      embeddingModelConfigId: null,
      updatedAt: runtime.now(),
    }
  );
}

/** 开关与在途 claim 的撤销在同一事务提交；关闭后手动单张识别同样被拒绝。 */
export async function setStickerRecognitionEnabled(enabled: boolean): Promise<void> {
  const runtime = getStickersRuntimeDependencies();
  await runtime.repository.setRecognitionEnabled(enabled, runtime.now());
  emitStickerRecognitionChanged(enabled);
  emitStickerAnnotationChanged();
}

/** 向量化开关只改变是否发起请求，不触碰已有向量与索引发布状态。 */
export async function setStickerVectorizationEnabled(enabled: boolean): Promise<void> {
  const runtime = getStickersRuntimeDependencies();
  await runtime.repository.setVectorizationEnabled(enabled, runtime.now());
  emitStickerVectorizationChanged(enabled);
  emitStickerProcessingChanged();
}

/** 显式发起识图 / 向量化前的能力门禁，关闭时把提示交回调用方。 */
export async function requireStickerCapabilityEnabled(capability: StickerCapability): Promise<StickerSystemConfig> {
  const config = await getStickerSystemConfig();
  const enabled = capability === 'recognition' ? config.recognitionEnabled : config.vectorizationEnabled;
  if (!enabled) throw new StickerCapabilityDisabledError(capability);
  return config;
}

/** AI 收藏和搜索不经过前台队列，随调用方取消或对应能力关闭而中止。 */
export async function withStickerModelRequest<T>(
  capability: StickerCapability,
  caller: AbortSignal | undefined,
  run: (signal: AbortSignal, config: StickerSystemConfig) => Promise<T>,
): Promise<T> {
  throwIfAbortSignalAborted(caller);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const subscribe = capability === 'recognition' ? subscribeStickerRecognitionChanged : subscribeStickerVectorizationChanged;
  const unsubscribe = subscribe(enabled => { if (!enabled) cancel(); });
  caller?.addEventListener('abort', cancel, { once: true });
  try {
    const config = await requireStickerCapabilityEnabled(capability);
    throwIfAbortSignalAborted(controller.signal);
    return await run(controller.signal, config);
  } catch (error) {
    throwIfAbortSignalAborted(caller);
    if (controller.signal.aborted) throw new StickerCapabilityDisabledError(capability);
    throw error;
  } finally {
    unsubscribe();
    caller?.removeEventListener('abort', cancel);
  }
}

/** 选择边界复用资产的类型与连接完整性规则。 */
async function requireValidModelConfig(
  modelConfigId: string,
  requirement: StickerModelRequirementKind,
): Promise<StickerModelConfigRef> {
  const runtime = getStickersRuntimeDependencies();
  const config = await runtime.auxiliaryModels.getModelConfigById(modelConfigId);
  const valid = evaluateStickerModelConfig(config, requirement);
  if (!valid) {
    throw new Error(
      requirement === 'ocr'
        ? '视觉识别模型必须选择辅助模型中心配置完整的 ocr 类模型'
        : '向量化模型必须选择辅助模型中心配置完整的 embedding 类模型',
    );
  }
  return valid;
}

/**
 * 设置识别模型。持久化成功后立刻发出标注 pending 信号：worker 会自行判断是否
 * 真的有 pending 任务，因此这里不需要先查库；这样已经积压的标注不必等到
 * pathname 变化、重新前台或冷启动才恢复。清空配置不发信号，避免没有模型时
 * 反复唤醒 worker。任何模型请求都只发生在 worker 里，不在保存事务内。
 */
export async function setStickerRecognitionModel(
  modelConfigId: string | null,
): Promise<StickerSystemConfig> {
  const normalized = modelConfigId?.trim() || null;
  if (normalized) {
    await requireValidModelConfig(normalized, 'ocr');
  }
  const saved = await saveStickerSystemConfig({ recognitionModelConfigId: normalized });
  if (normalized) {
    emitStickerAnnotationPending();
  }
  return saved;
}

/** 切换只撤销旧任务并更新所选模型，不授权为新模型重建索引。 */
export async function setStickerEmbeddingModel(
  modelConfigId: string | null,
): Promise<StickerSystemConfig> {
  const normalized = modelConfigId?.trim() || null;
  if (normalized) {
    await requireValidModelConfig(normalized, 'embedding');
  }
  return getStickersRuntimeDependencies().withEmbeddingMaintenance(async () => {
    const saved = await saveStickerSystemConfig({ embeddingModelConfigId: normalized });
    await syncStickerEmbeddingModel();
    return saved;
  });
}

export async function syncStickerEmbeddingModel(): Promise<void> {
  const runtime = getStickersRuntimeDependencies();
  const before = await runtime.repository.getEmbeddingIndexControl();
  const model = await resolveStickerEmbeddingModel();
  await runtime.repository.syncEmbeddingModel(model
    ? { modelConfigId: model.id, modelConfigUpdatedAt: model.updatedAt, dimension: null } : null, before.revision);
  emitStickerProcessingChanged();
}

async function saveStickerSystemConfig(
  patch: Partial<Pick<StickerSystemConfig, 'recognitionModelConfigId' | 'embeddingModelConfigId'>>,
): Promise<StickerSystemConfig> {
  const runtime = getStickersRuntimeDependencies();
  const current = await getStickerSystemConfig();
  const next: StickerSystemConfig = {
    recognitionEnabled: current.recognitionEnabled,
    vectorizationEnabled: current.vectorizationEnabled,
    recognitionModelConfigId: patch.recognitionModelConfigId === undefined
      ? current.recognitionModelConfigId
      : patch.recognitionModelConfigId,
    embeddingModelConfigId: patch.embeddingModelConfigId === undefined
      ? current.embeddingModelConfigId
      : patch.embeddingModelConfigId,
    updatedAt: runtime.now(),
  };
  await runtime.repository.saveStickerSystemConfig(next, next.updatedAt);
  emitStickerProcessingChanged();
  return next;
}

export async function listStickerModelCandidates(
  requirement: StickerModelRequirementKind,
): Promise<StickerModelConfigRef[]> {
  const runtime = getStickersRuntimeDependencies();
  // 候选与运行解析共用可用性判定，创建模型仍属于辅助模型中心。
  const configs = await runtime.auxiliaryModels.listModelConfigsByRequirement(requirement);
  return configs.filter((config) => evaluateStickerModelConfig(config, requirement) !== null);
}

/**
 * 当前绑定模型的展示投影：presentation 只消费这一层，不直接访问 repository 或
 * 辅助模型中心。它与 picker 的 candidate list 是两件独立的事——candidate 只在
 * 用户打开 picker 后才加载，用它反查已配置模型会让首次进入页面显示成
 * “所选模型不可用”，而且 recognition / embedding 共用一个 state 时互相污染。
 * 这里分别解析两个绑定，任何一个都只反映自己的状态。
 */
export interface StickerSystemModelSelection {
  recognition: StickerModelSelection;
  embedding: StickerModelSelection;
  embeddingContext: StickerEmbeddingModelContext | null;
}

export async function getStickerSystemModelSelection(
  snapshot?: StickerSystemConfig,
): Promise<StickerSystemModelSelection> {
  const runtime = getStickersRuntimeDependencies();
  const config = snapshot ?? await getStickerSystemConfig();
  const [recognitionConfig, embeddingConfig] = await Promise.all([
    config.recognitionModelConfigId
      ? runtime.auxiliaryModels.getModelConfigById(config.recognitionModelConfigId)
      : null,
    config.embeddingModelConfigId
      ? runtime.auxiliaryModels.getModelConfigById(config.embeddingModelConfigId)
      : null,
  ]);
  const embedding = evaluateStickerModelSelection(config.embeddingModelConfigId, embeddingConfig, 'embedding');
  return {
    recognition: evaluateStickerModelSelection(
      config.recognitionModelConfigId,
      recognitionConfig,
      'ocr',
    ),
    embedding,
    embeddingContext: embeddingConfig && embedding.status === 'active' ? {
      modelConfigId: embeddingConfig.id,
      modelConfigUpdatedAt: embeddingConfig.updatedAt,
      dimension: null,
    } : null,
  };
}

/**
 * Sticker-owned recognition resolver：只读取 Sticker 业务配置里的模型 ID，
 * 不读取 OCR capability binding，也不读取 OCR task prompt；
 * prompt 与 JSON contract 由 Sticker Recognition Gateway 注入。
 * 未配置或失效返回 null，annotation worker 不领取新任务、不循环刷错误。
 */
export async function resolveStickerRecognitionModel(): Promise<StickerModelConfigRef | null> {
  const config = await getStickerSystemConfig();
  if (!config.recognitionModelConfigId) return null;
  const runtime = getStickersRuntimeDependencies();
  const model = await runtime.auxiliaryModels.getModelConfigById(config.recognitionModelConfigId);
  return evaluateStickerModelConfig(model, 'ocr');
}

/** embedding resolver：模型必须存在、连接完整且 capabilityKind 为 embedding。 */
export async function resolveStickerEmbeddingModel(snapshot?: StickerSystemConfig): Promise<StickerModelConfigRef | null> {
  const config = snapshot ?? await getStickerSystemConfig();
  if (!config.embeddingModelConfigId) return null;
  const runtime = getStickersRuntimeDependencies();
  const model = await runtime.auxiliaryModels.getModelConfigById(config.embeddingModelConfigId);
  return evaluateStickerModelConfig(model, 'embedding');
}
