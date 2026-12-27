/** 官方来源有独立权限与名称；沿用统一 Runtime，不替换用户选择的普通联网工具。 */
import { MoonshotToolsClient, type MoonshotFormulaName, type MoonshotFormulaInput, type OfficialToolResult } from '@platform/ai';
import type { Tool, ToolContext } from '@shared/aiTools';
import { officialToolObservation, truncateOfficialPage } from './OfficialToolObservation';

function createClient(context: ToolContext) {
  return new MoonshotToolsClient({
    baseURL: context.aiConfig.baseURL || context.aiConfig.apiBaseUrl,
    apiKey: context.aiConfig.apiKey,
  });
}

const observation = <T>(result: OfficialToolResult<T>) => officialToolObservation('Kimi', result);

export const KimiWebSearchTool: Tool<{ query: string; limit?: number }, ToolContext> = {
  name: 'kimi_web_search',
  definition: {
    name: 'kimi_web_search',
    description: '通过 Kimi 官方搜索工具去网上找答案，返回标题、链接、站点、日期和摘要。',
    parameters: { type: 'object', properties: {
      query: { type: 'string', minLength: 1, maxLength: 300, pattern: '\\S', description: '搜索关键词' },
      limit: { type: 'integer', minimum: 1, maximum: 10, description: '最多返回条数，默认 5' },
    }, required: ['query'], additionalProperties: false },
  },
  async execute(input, context) { return observation(await createClient(context).search(input, context.abortSignal)); },
};

export const KimiWebFetchTool: Tool<{ url: string }, ToolContext> = {
  name: 'kimi_web_fetch',
  definition: {
    name: 'kimi_web_fetch',
    description: '通过 Kimi 官方服务读一篇公开网页的正文和来源链接，最多给 20000 个字符，超出会标明被截断。需要登录的页面读不到。',
    parameters: { type: 'object', properties: {
      url: { type: 'string', minLength: 1, maxLength: 2048, pattern: '^https?://', description: '公开 HTTP 或 HTTPS 网页地址；由 Moonshot 服务执行抓取与安全检查' },
    }, required: ['url'], additionalProperties: false },
  },
  async execute({ url }, context) {
    return observation(truncateOfficialPage(await createClient(context).fetchPage(url, context.abortSignal)));
  },
};

/** 每个 Formula 是独立权限项；调用者不能指定任意 URI 或切入云端 memory。 */
function formulaTool(formula: MoonshotFormulaName, name: string, description: string): Tool<MoonshotFormulaInput, ToolContext> {
  return {
    name,
    definition: {
      name,
      description: `${description}先不传参数就能拿到官方对功能的说明，再按说明填 function_name 和 arguments。`,
      parameters: { type: 'object', properties: {
        function_name: { type: 'string', minLength: 1, maxLength: 128, description: '官方声明中的函数名；只有一个函数时可以省略' },
        arguments: { type: 'object', additionalProperties: true, description: '官方函数的参数对象；需要补充时以返回的官方声明为准' },
      }, additionalProperties: false },
    },
    async execute(input, context) {
      const result = await createClient(context).executeFormula(formula, input, context.abortSignal);
      if (result.ok === false) return observation(result);
      // protected 密文和普通输出都原样交回同一模型续轮，不附加资料包装。
      return { success: true, data: result.data, message: result.data.kind === 'output'
        ? result.data.output : `${result.data.message}\n${JSON.stringify(result.data.functions)}` };
    },
  };
}

export const KimiMewTool = formulaTool('mew', 'kimi_mew', '用 Kimi 官方的 mew 随机来一声猫叫和一句祝福。');
export const KimiConvertTool = formulaTool('convert', 'kimi_convert', '用 Kimi 官方的换算功能，换算长度、重量、体积、温度、面积、时间、能量、压力、速度或货币。');
export const KimiRethinkTool = formulaTool('rethink', 'kimi_rethink', '用 Kimi 官方的 rethink 把脑子里的想法理一理。');
export const KimiRandomChoiceTool = formulaTool('random-choice', 'kimi_random_choice', '拿不定主意的时候，用 Kimi 官方的随机选择帮自己挑一个。');
export const KimiExcelTool = formulaTool('excel', 'kimi_excel', '用 Kimi 官方功能分析 Excel / CSV 数据。只提交它支持的数据，不会自动读取或上传手机里的文件。');
export const KimiDateTool = formulaTool('date', 'kimi_date', '用 Kimi 官方功能处理日期和时间；涉及具体时区时在参数里写清楚。');
export const KimiBase64Tool = formulaTool('base64', 'kimi_base64', '用 Kimi 官方功能做 Base64 编码或解码。');
