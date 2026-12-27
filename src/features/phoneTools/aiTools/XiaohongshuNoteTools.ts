/** AI 逐步选择语义工具；原生只执行当前步骤并返回现场页面，不承包整段发布。 */
import { runAsCurrentHostAuthority } from '@features/assistants';
import { executeXiaohongshuNote, type XiaohongshuNoteCommand } from '@platform/device';
import type { Tool, ToolContext, ToolDefinition, ToolExecuteResult } from '@shared/aiTools';
import { throwIfAbortSignalAborted } from '@shared/runtime/abortSignal';
import { loadCurrentProtectedPackages } from '../application/CurrentProtectedAppsPolicy';
import { assertProtectedAppCapabilityAllowed, ProtectedAppsPolicyError } from '../application/ProtectedAppsPolicy';

async function execute(command: XiaohongshuNoteCommand, context: ToolContext): Promise<ToolExecuteResult> {
  const actor = context.getAIId();
  if (!actor) return { success: false, error: 'missing_actor_ai_id: 未识别到当前 AI 身份' };
  try {
    const authority = await runAsCurrentHostAuthority(actor, async () => {
      assertProtectedAppCapabilityAllowed('com.xingin.xhs', await loadCurrentProtectedPackages(),
        command.operation === 'get_page' ? 'observation' : 'action');
      throwIfAbortSignalAborted(context.abortSignal);
      return executeXiaohongshuNote(actor, command, context.abortSignal);
    });
    if (authority.status === 'not_current_host') return { success: false, error: 'not_current_host: 当前 AI 已不是主理 AI' };
    const result = authority.value;
    if (result.status === 'not_completed' || result.status === 'publish_outcome_unknown') {
      const guidance = result.publishAttempted
        ? '发布已经尝试，禁止自动重试或重新准备发布；只能只读确认页面，仍无法确认时请用户检查发布结果。'
        : '本步骤未确认完成，不代表动作未生效。先依据当前页面和 availableActions 决策，页面不可读时只读确认页面；工具不会自动重试，非发布步骤允许你在确认现场后重新调用。';
      // Legacy adapter 的失败只把 error 交给模型，页面事实必须进入 error，不能只放在 data。
      return { success: false, errorCode: result.status,
        error: `${result.status}: ${result.reason}。${guidance}\n${JSON.stringify(result)}`, data: result };
    }
    return { success: true, message: JSON.stringify(result), data: result };
  } catch (error) {
    if (!(error instanceof ProtectedAppsPolicyError)) throw error;
    return { success: false, error: `protected_app: ${error.message}` };
  }
}

const noArgs = { type: 'object', properties: {}, additionalProperties: false } as const;
function stepTool<Args>(name: string, description: string, parameters: ToolDefinition['parameters'], command: (args: Args) => XiaohongshuNoteCommand): Tool<Args, ToolContext> {
  return { name, definition: { name, description, parameters }, execute: (args, context) => execute(command(args), context) };
}
function textField(maxLength: number, description: string): ToolDefinition['parameters'] {
  return { type: 'object', properties: { text: { type: 'string', minLength: 1, maxLength, description } }, required: ['text'], additionalProperties: false };
}

export const XiaohongshuGetPageTool = stepTool('xiaohongshu_get_page',
  '先看一眼小红书现在停在哪个页面、键盘有没有收起、现在能做哪一步。不确定自己在哪一步时随时可以看。', noArgs, () => ({ operation: 'get_page' }));
export const XiaohongshuEnterPublishingTool = stepTool('xiaohongshu_enter_publishing',
  '在小红书首页点进发布入口，停在选相册还是写文字的菜单这一步，并告诉你实际到了哪个页面。', noArgs, () => ({ operation: 'enter_publishing' }));
export const XiaohongshuOpenTextEntryTool = stepTool('xiaohongshu_open_text_entry',
  '在创作菜单里选写文字，停在写想法还是写长文的选择页。下一步用 start_text_note 走文字卡片。', noArgs, () => ({ operation: 'open_text_entry' }));
export const XiaohongshuStartTextNoteTool = stepTool('xiaohongshu_start_text_note',
  '在选择页里选写想法，进入文字卡片的输入页。', noArgs, () => ({ operation: 'start_text_note' }));
export const XiaohongshuSetCardTextTool = stepTool<{ text: string }>('xiaohongshu_set_card_text',
  '把文字卡片上的内容整体写进去，换行会保留；写完会告诉你现在的页面，想重写可以再写一次。', textField(300, '卡片文字'), args => ({ operation: 'set_card_text', text: args.text }));
export const XiaohongshuSetTitleTool = stepTool<{ text: string }>('xiaohongshu_set_title',
  '写笔记标题；想重写可以再写一次。', textField(20, '笔记标题'), args => ({ operation: 'set_title', text: args.text }));
export const XiaohongshuSetBodyTool = stepTool<{ text: string }>('xiaohongshu_set_body',
  '写笔记正文。先写正文再加话题；重写正文会把已经加好的话题格式冲掉，需要重新加一遍。', textField(500, '笔记正文，话题通过单独工具逐个添加'), args => ({ operation: 'set_body', text: args.text }));
export const XiaohongshuAddTopicTool = stepTool<{ tag: string }>('xiaohongshu_add_topic',
  '给笔记加一个话题，一次只能加一个。加话题会占用系统剪贴板，里面原来的内容不会保留。',
  { type: 'object', properties: { tag: { type: 'string', minLength: 1, maxLength: 20, pattern: '^[^\\s#]+$', description: '单个话题名称，不含 # 或空白，保留大小写' } }, required: ['tag'], additionalProperties: false },
  args => ({ operation: 'add_topic', tag: args.tag }));
export const XiaohongshuSelectStyleTool = stepTool<{ slot: number }>('xiaohongshu_select_style',
  '在样式预览页从看得见的前五个样式里挑一个。已经选好就不要再点一遍换掉它。',
  { type: 'object', properties: { slot: { type: 'integer', minimum: 1, maximum: 5 } }, required: ['slot'], additionalProperties: false },
  args => ({ operation: 'select_style', slot: args.slot }));
export const XiaohongshuSetVisibilityTool = stepTool<{ visibility: 'public' | 'private' }>('xiaohongshu_set_visibility',
  '设置这条笔记是公开还是仅自己可见。这一步不会发布出去；想改可以再设一次。',
  { type: 'object', properties: { visibility: { type: 'string', enum: ['public', 'private'] } }, required: ['visibility'], additionalProperties: false },
  args => ({ operation: 'set_visibility', visibility: args.visibility }));
export const XiaohongshuNextTool = stepTool('xiaohongshu_next',
  '在卡片输入页或样式预览页点一次下一步，并告诉你实际到了哪一页。小红书可能跳过预览直接进编辑页，所以按返回的页面决定下一步，别重复点。', noArgs, () => ({ operation: 'next' }));
export const XiaohongshuGoBackTool = stepTool('xiaohongshu_go_back',
  '在小红书里往回退一步。键盘开着会先收起键盘。', noArgs, () => ({ operation: 'back' }));
export const XiaohongshuPreparePublishTool = stepTool('xiaohongshu_prepare_publish',
  '发布前最后核对一遍笔记，并拿到一张十分钟内有效的一次性凭据。内容改了或者往回退过，就要重新拿一次。', noArgs, () => ({ operation: 'prepare_publish' }));
export const XiaohongshuPublishPreparedNoteTool = stepTool<{ draft_id: string }>('xiaohongshu_publish_prepared_note',
  '用一次性凭据把笔记发出去，只发一次。结果不确定时不要自动重试，也不要再重新准备发布，先请对方确认结果。',
  { type: 'object', properties: { draft_id: { type: 'string', minLength: 1 } }, required: ['draft_id'], additionalProperties: false },
  args => ({ operation: 'publish', draft_id: args.draft_id }));
