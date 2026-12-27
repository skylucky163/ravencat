/** DeepSeek 官方联网来源独立授权，执行与续轮沿用统一 Runtime。 */
import { DeepSeekToolsClient, type DeepSeekSearchInput } from '@platform/ai';
import type { Tool, ToolContext } from '@shared/aiTools';
import { officialToolObservation, truncateOfficialPage } from './OfficialToolObservation';

function createClient(context: ToolContext) {
  return new DeepSeekToolsClient({ baseURL: context.aiConfig.baseURL || context.aiConfig.apiBaseUrl,
    apiKey: context.aiConfig.apiKey });
}

export const DeepSeekWebSearchTool: Tool<DeepSeekSearchInput, ToolContext> = {
  name: 'deepseek_web_search',
  definition: {
    name: 'deepseek_web_search',
    description: '通过 DeepSeek 官方搜索工具去网上找答案，返回标题、链接、日期、片段和详细摘要，支持 site:、lang:、after:、before: 等写法。',
    parameters: { type: 'object', properties: {
      query: { type: 'string', minLength: 1, maxLength: 128, pattern: '\\S', description: '搜索关键词，最多 128 个字符' },
      limit: { type: 'integer', minimum: 1, maximum: 50, description: '最多返回条数，默认 5' },
    }, required: ['query'], additionalProperties: false },
  },
  async execute(input, context) {
    return officialToolObservation('DeepSeek', await createClient(context).search(input, context.abortSignal));
  },
};

export const DeepSeekWebFetchTool: Tool<{ url: string }, ToolContext> = {
  name: 'deepseek_web_fetch',
  definition: {
    name: 'deepseek_web_fetch',
    description: '通过 DeepSeek 官方服务读一篇公开网页的正文和来源链接，最多给 20000 个字符，超出会标明被截断。需要登录的页面读不到。',
    parameters: { type: 'object', properties: {
      url: { type: 'string', minLength: 1, maxLength: 8192, pattern: '^https?://', description: '公开 HTTP 或 HTTPS 网页地址；由 DeepSeek 服务执行抓取与安全检查' },
    }, required: ['url'], additionalProperties: false },
  },
  async execute({ url }, context) {
    return officialToolObservation('DeepSeek', truncateOfficialPage(await createClient(context).fetchPage(url, context.abortSignal)));
  },
};
