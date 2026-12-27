/** Host 按用途冻结已授权工具；拆包只改变 schema 暴露，不改变执行权限。 */
import type { AgentTool, AgentToolExecutionResult, JsonSchema } from '@shared/aiTools';
import type { AgentDeferredToolPackageHint, AgentToolRegistry } from '@platform/agentRuntime';
import type { PromptToolInstructions } from '@shared/prompt';

export interface ToolPackageRuntimeBinding {
  packageId: string;
  tool: AgentTool;
}

// 目录只标出能力范围，避免把部分授权的工具包描述成全量可用。
const PACKAGE_TITLES: Record<string, string> = {
  codeWorks: '网页作品库', xiaohongshu: '小红书文字笔记', kimiOfficial: 'Kimi 官方工具',
  deepseekOfficial: 'DeepSeek 联网', webTools: '联网', media: '图片与图库',
  applicationSettings: '头像、背景与个人资料', groupChat: '群聊', protocol: '协议空间',
  moments: '时刻互动', wallet: '羽库记账', calls: '通话', memory: '记忆与聊天记录',
  assistants: 'AI 关系与身份', deviceControl: '手机操作', phoneTools: '手机环境',
  screenCapture: '屏幕读取', companion: '自主唤醒与日程', chat: '聊天',
  mail: '邮件', stickers: '表情包', togetherListening: '一起听', neteaseMusic: '网易云音乐',
};

// 只有包名难以表达的用途才添加短提示，来源限于本轮仍需拆包的工具。
const TOOL_HINTS: Record<string, string> = {
  web_search: '搜索', web_fetch: '读网页', download_file: '下载文件',
  send_voice_message: '语音', reply_to_message: '引用回复', set_private_chat_block: '拉黑与解除拉黑',
  generate_image: '生图', send_image: '发图', get_current_location: '定位', read_clipboard: '剪贴板',
  get_foreground_app: '前台应用', get_app_usage: '应用使用时长', open_app: '打开应用',
  search_installed_apps: '查找应用', soft_lock_app: '限时锁定', release_soft_lock: '解除锁定',
  set_alarm: '闹钟', show_alarms: '闹钟', dismiss_alarm: '闹钟', snooze_alarm: '闹钟', get_next_alarm: '闹钟',
  release_host_cooldown: '解除冷静期', convert_exited_group_history_to_memory: '退出群聊的历史转记忆',
  stop_follow_up: '停止跟进',
  invite_listening_together: '发起邀请', respond_to_listening_invitation: '接受或拒绝邀请', leave_listening_together: '退出一起听',
};

export const OPEN_TOOL_PACKAGE_NAME = 'open_tool_package';

export function registerToolPackagesForHostRun(input: {
  registry: AgentToolRegistry;
  allowedToolNames: readonly string[];
  bindings: readonly ToolPackageRuntimeBinding[];
  directToolNames?: readonly string[];
}): {
  packageToolNames: string[];
  metaToolNames: string[];
  visibleToolNames: () => string[];
  resolveDeferredToolPackage: (toolName: string) => AgentDeferredToolPackageHint | undefined;
  instructions: () => PromptToolInstructions;
} {
  const allowed = new Set(input.allowedToolNames);
  const directNames = new Set(input.directToolNames);
  const direct: string[] = [];
  const packed = new Map<string, string[]>();
  const packageByTool = new Map<string, string>();
  for (const { packageId, tool: { descriptor: { name } } } of input.bindings) {
    if (!allowed.has(name)) continue;
    if (directNames.has(name)) {
      direct.push(name);
      continue;
    }
    if (!PACKAGE_TITLES[packageId]) throw new Error(`工具包缺少用途描述：${packageId}`);
    const names = packed.get(packageId);
    if (names) names.push(name);
    else packed.set(packageId, [name]);
    packageByTool.set(name, packageId);
  }
  // 展开状态只属于当前 Host Run，调用方无法从上一轮注入或恢复。
  const openIds = new Set<string>();
  const catalog = packed.size === 0 ? '' : [
    '其他可用能力（按需调用 open_tool_package）',
    ...[...packed].map(([id, names]) => {
      const hints = new Set(names.map(name => TOOL_HINTS[name]).filter(Boolean));
      return `${id}：${[PACKAGE_TITLES[id], ...hints].join('、')}`;
    }),
  ].join('\n');
  if (packed.size > 0) {
    const inputSchema: JsonSchema = {
      type: 'object',
      properties: { package_id: { type: 'string', enum: [...packed.keys()], description: '可用工具包 ID' } },
      required: ['package_id'],
      additionalProperties: false,
    };
    input.registry.register({
      descriptor: {
        name: OPEN_TOOL_PACKAGE_NAME,
        description: '拆开工具包，下一步即可使用包内工具，仅本次回复有效。',
        inputSchema,
        owner: 'host:tool-packages', source: 'local', risk: 'safe_read', idempotency: 'idempotent',
      },
      async execute(value): Promise<AgentToolExecutionResult<unknown>> {
        const { package_id: id } = value as { package_id: string };
        // 参数已通过 Runtime 的模型输出边界校验；这里信任 enum 契约。
        openIds.add(id);
        return {
          status: 'success',
          data: { packageId: id },
          // 回执紧邻下一次生成，直接给出同一份授权清单里的精确名称，参数定义仍只放在 tools。
          modelContent: `${id} 已拆开，可调用 ${packed.get(id)!.join('、')}。`,
          // 展开状态仅属于本次 Run，拆包调用与回执不得在后续独立 Run 中伪造已展开事实。
          metadata: { currentRunOnly: true },
        };
      },
    });
  }
  return {
    packageToolNames: [...direct, ...packageByTool.keys()],
    metaToolNames: packed.size > 0 ? [OPEN_TOOL_PACKAGE_NAME] : [],
    visibleToolNames: () => [...direct, ...[...packed].flatMap(([id, names]) => openIds.has(id) ? names : [])],
    resolveDeferredToolPackage: (toolName: string) => {
      const packageId = packageByTool.get(toolName);
      return packageId
        ? { packageId, loaderToolName: OPEN_TOOL_PACKAGE_NAME }
        : undefined;
    },
    instructions: () => ({ catalog }),
  };
}
