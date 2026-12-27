/** 完整用户库的进度查询，不使用图库分页数量推算整批进度。 */
import type { StickerProcessingProgress, StickerVectorStatus } from '../domain/StickerProcessing';
import { getStickersRuntimeDependencies } from './StickerRuntime';
import { getStickerSystemConfig, getStickerSystemModelSelection } from './StickerSystemModels';
import { getStickerEmbeddingActivity } from './StickerProcessingSignal';

export async function getStickerProcessingProgress(): Promise<StickerProcessingProgress> {
  const runtime = getStickersRuntimeDependencies();
  // 同一次投影的模型与开关必须来自同一份配置快照。
  const config = await getStickerSystemConfig();
  const { recognition, embedding, embeddingContext } = await getStickerSystemModelSelection(config);
  const [rows, control] = await Promise.all([
    runtime.repository.listUserStickerProcessing(embeddingContext),
    runtime.repository.getEmbeddingIndexControl(),
  ]);
  const embeddingPublished = embeddingContext !== null && control.publishedModelId === embeddingContext.modelConfigId
    && control.publishedModelUpdatedAt === embeddingContext.modelConfigUpdatedAt;
  const embeddingActivity = config.vectorizationEnabled ? getStickerEmbeddingActivity() : null;
  const embeddingCanBackfill = embeddingPublished || rows.some(row => row.hasEmbedding);
  const activeIds = new Set(embeddingActivity?.stickerIds);
  const items = rows.map(row => {
    let vectorStatus: StickerVectorStatus;
    if (row.sticker.annotationStatus !== 'ready') vectorStatus = 'waiting_annotation';
    else if (embedding.status === 'unconfigured') vectorStatus = 'unconfigured';
    else if (!embeddingContext) vectorStatus = 'unavailable';
    else if (activeIds.has(row.sticker.id)) vectorStatus = 'processing';
    else if (row.embeddingError) vectorStatus = 'failed';
    else if (row.hasEmbedding) vectorStatus = 'ready';
    else if (!embeddingCanBackfill) vectorStatus = 'pending_rebuild';
    else vectorStatus = 'pending';
    return { ...row, vectorStatus };
  });
  return { items, recognitionModel: recognition, embeddingModel: embedding,
    embeddingPublished, embeddingCanBackfill,
    recognitionEnabled: config.recognitionEnabled, vectorizationEnabled: config.vectorizationEnabled,
    embeddingActivity };
}
