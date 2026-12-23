import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import { ErrorMessage } from '../../../../foundation/errorMessage.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';
import type { WebSearchToolOptions } from "./webSearchTool/webSearchToolOptions.ts";
export type { WebSearchToolOptions } from "./webSearchTool/webSearchToolOptions.ts";

/** 网络搜索工具：可注入搜索实现，未配置时明确提示（不静默失败）。 */
export class WebSearchTool {
  /** 工具定义。 */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.webSearch,
    description: ToolTexts.description(TOOL_NAMES.webSearch),
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.webSearch, 'query') },
      },
      required: ['query'],
    },
  };

  /**
   * @param options 工具选项（可注入搜索实现）。
   */
  public constructor(private readonly options: WebSearchToolOptions = {}) {}

  /** 执行搜索。
   * @param call 工具调用（实参含 query）。
   * @param _context 工具上下文（本工具未使用，忽略）。
   * @returns 执行结果：成功附搜索摘要；未配置实现或搜索异常返回失败。
   */
  public async handle(call: ToolCall, _context: ToolContext): Promise<ToolResult> {
    const query = String(call.arguments['query'] ?? '');
    const provider = this.options.provider;
    if (provider !== undefined) {
      try {
        const results = await provider.search(query);
        if (results.length === 0) {
          return { callId: call.id, ok: true, output: `（没有搜索结果）` };
        }
        return {
          callId: call.id,
          ok: true,
          output: results
            .map(
              (result, index) =>
                `${String(index + 1)}. ${result.title}\n   ${result.url}${
                  result.snippet === undefined || result.snippet === ''
                    ? ''
                    : `\n   ${result.snippet}`
                }`,
            )
            .join('\n'),
        };
      } catch (error) {
        return { callId: call.id, ok: false, error: ErrorMessage.of(error) };
      }
    }
    const search = this.options.search;
    if (search === undefined) {
      return { callId: call.id, ok: false, error: `未配置搜索服务（构造时注入 search 实现）` };
    }
    try {
      const output = await search(query);
      return { callId: call.id, ok: true, output };
    } catch (error) {
      return { callId: call.id, ok: false, error: ErrorMessage.of(error) };
    }
  }
}
