import type { AgentToolExecutionContext, AgentToolExecutionResult, ToolDefinition } from '@shared/aiTools';
import { mediaImageFailure } from '@features/media';
import { StickerLibraryFullError, StickerNotFoundError } from '../domain/Sticker';
import { StickerCapabilityDisabledError } from '../domain/StickerSystemConfig';
import { addAISticker, maintainAISticker, AIStickerCommandError } from '../application/AIStickerCommands';

async function execute(command: () => Promise<unknown>): Promise<AgentToolExecutionResult<unknown>> {
  try {
    const data = await command();
    return { status: 'success', data, modelContent: JSON.stringify(data) };
  } catch (error) {
    if (error instanceof StickerCapabilityDisabledError) {
      return { status: 'error', code: error.capability === 'recognition' ? 'RECOGNITION_DISABLED' : 'VECTORIZATION_DISABLED',
        retryable: false, modelContent: error.message };
    }
    const media = mediaImageFailure(error);
    if (media) return media;
    if (error instanceof AIStickerCommandError || error instanceof StickerLibraryFullError || error instanceof StickerNotFoundError) {
      return { status: 'error', code: error instanceof AIStickerCommandError ? error.code : error.name,
        retryable: false, modelContent: error.message };
    }
    throw error;
  }
}

export const AddOwnStickerTool = {
  name: 'add_own_sticker',
  definition: {
    name: 'add_own_sticker', description: '把一张静态图片收进自己的表情库。',
    parameters: { type: 'object', properties: {
      media_asset_id: { type: 'string', minLength: 1, maxLength: 120, description: '聊天图片或 download_image 返回的 mediaAssetId' },
      name: { type: 'string', minLength: 1, maxLength: 120, description: '可选初始名称，识别成功后使用标准标注名称' },
    }, required: ['media_asset_id'], additionalProperties: false },
  } satisfies ToolDefinition,
  execute: (input: Parameters<typeof addAISticker>[0], context: AgentToolExecutionContext) => execute(() => addAISticker(input, context)),
};

export const MaintainOwnStickerTool = {
  name: 'maintain_own_sticker',
  definition: {
    name: 'maintain_own_sticker', description: '整理自己收藏的表情。inspect 看它现在的状态；recognize 重新识别一次；embed 用现有语义重新建立检索；edit 改名称、描述、标签或情绪（必须给出 description，改完不会自动重建检索）；delete 把这张收藏删掉。识别得不对时，可以先用 view_image 看一眼再 edit。',
    parameters: { type: 'object', properties: {
      sticker_id: { type: 'string', minLength: 1, maxLength: 120 },
      action: { type: 'string', enum: ['inspect', 'recognize', 'embed', 'edit', 'delete'] },
      name: { type: 'string', minLength: 1, maxLength: 120 },
      description: { type: 'string', minLength: 1, maxLength: 500 },
      tags: { type: 'array', maxItems: 12, items: { type: 'string', minLength: 1, maxLength: 40 } },
      emotion: { type: 'string', maxLength: 40 },
    }, required: ['sticker_id', 'action'], additionalProperties: false },
  } satisfies ToolDefinition,
  execute: (input: Parameters<typeof maintainAISticker>[0], context: AgentToolExecutionContext) => execute(() => maintainAISticker(input, context)),
};
