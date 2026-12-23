import { ErrorMessage } from '../../../../foundation/errorMessage.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import type { LspPort } from '../../../../contracts/ports/tool/lsp/lspPort.ts';
import { LSP_HOVER_TOOL_NAME } from '../../lsp/lspToolNames.ts';
import { LspToolsShared } from './lspToolsShared.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';

/**
 * @beta
 * 模型面工具：悬停文档。
 */
export class LspHoverTool {
  /**
   * 工具定义：lsp_hover 工具的名称、描述与参数 schema。
   * 让模型获取光标处符号的悬停文档（类型签名/注释，需已配置 LSP 服务器）。
   */
  public readonly definition: ToolDefinition = {
    name: LSP_HOVER_TOOL_NAME,
    description: ToolTexts.description(LSP_HOVER_TOOL_NAME),
    parameters: {
      type: 'object',
      properties: {
        file: { type: 'string', description: ToolTexts.parameter(LSP_HOVER_TOOL_NAME, 'file') },
        line: { type: 'number', description: ToolTexts.parameter(LSP_HOVER_TOOL_NAME, 'line') },
        character: { type: 'number', description: ToolTexts.parameter(LSP_HOVER_TOOL_NAME, 'character') },
      },
      required: ['file', 'line', 'character'],
    },
  };

  public constructor(private readonly lsp: LspPort) {}

  /**
   * 执行 lsp_hover：解析目标位置并委托 LspPort 取悬停文档。
   * @param call 模型传入的工具调用（含 file / line / character）。
   * @param _context 工具执行上下文（本工具不依赖，保留签名兼容）。
   * @returns 命中时返回文档文本；无文档返回提示；LSP 异常返回 ok:false。
   */
  public async handle(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const target = LspToolsShared.parseTarget(call, context.workspaceRoot);
    if ('error' in target) {
      return { callId: call.id, ok: false, error: target.error };
    }
    try {
      const doc = await this.lsp.hover(target.file, target.line, target.character);
      return { callId: call.id, ok: true, output: doc ?? `无悬停文档` };
    } catch (error) {
      return {
        callId: call.id,
        ok: false,
        error: `LSP 悬停失败: ${String(ErrorMessage.of(error))}`,
      };
    }
  }
}
