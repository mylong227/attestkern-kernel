import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import type { LspPort } from '../../../../contracts/ports/tool/lsp/lspPort.ts';
import { LSP_STATUS_TOOL_NAME } from '../../lsp/lspToolNames.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';

/**
 * @beta
 * 模型面工具：LSP 状态自查（服务器名 + 就绪）。
 */
export class LspStatusTool {
  /**
   * 工具定义：lsp_status 工具的名称、描述与参数 schema。
   * 返回后端 LSP 代码导航是否就绪，便于调用跳转/引用前确认语言服务器已配置。
   */
  public readonly definition: ToolDefinition = {
    name: LSP_STATUS_TOOL_NAME,
    description: ToolTexts.description(LSP_STATUS_TOOL_NAME),
    parameters: {
      type: 'object',
      properties: {},
    },
  };

  public constructor(private readonly lsp: LspPort) {}

  /**
   * 执行 lsp_status：返回后端名与就绪状态。
   * @param call 模型传入的工具调用（本工具无参数）。
   * @param _context 工具执行上下文（本工具不依赖，保留签名兼容）。
   * @returns 始终 ok:true；`ready` 为 false 时如实说明「未连接/首次查询时懒启动」，不再恒报可用。
   */
  public async handle(call: ToolCall, _context: ToolContext): Promise<ToolResult> {
    const state =
      this.lsp.ready === undefined
        ? `可用`
        : this.lsp.ready
          ? `已就绪`
          : `未连接（首次查询时自动启动）`;
    return {
      callId: call.id,
      ok: true,
      output: `LSP 代码导航${String(state)}｜后端: ${String(this.lsp.name)}`,
    };
  }
}
