/** 完成意图只随实际可用的发送工具提供，普通聊天无需提前阅读媒体发送协议。 */
export const COMPLETION_INTENT_PARAMETER = {
  type: 'string' as const,
  enum: ['finish', 'continue'] as const,
  description: '回复已完整选 finish，无需补发文字；还要继续选 continue。同批全部成功时以最后一项为准，失败会自动续轮。',
} as const;
