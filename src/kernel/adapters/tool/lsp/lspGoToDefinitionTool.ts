import { ErrorMessage } from '../../../../foundation/errorMessage.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import type { LspPort } from '../../../../contracts/ports/tool/lsp/lspPort.ts';
import { LSP_GO_TO_DEFINITION_TOOL_NAME } from '../../lsp/lspToolNames.ts';
import { LspToolsShared } from './lspToolsShared.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';

/**
 * @beta
 * 模型面工具：跳转到符号定义。
 */
export class LspGoToDefinitionTool {
  /**
   * 工具定义：lsp_go_to_definition 工具的名称、描述与参数 schema。
   * 让模型按文件路径 + 行列跳转到符号定义（需已配置 LSP 服务器）。
   */
  public readonly definition: ToolDefinition = {
    name: LSP_GO_TO_DEFINITION_TOOL_NAME,
    description: ToolTexts.description(LSP_GO_TO_DEFINITION_TOOL_NAME),
    parameters: {
      type: 'object',
      properties: {
        file: { type: 'string', description: ToolTexts.parameter(LSP_GO_TO_DEFINITION_TOOL_NAME, 'file') },
        line: { type: 'number', description: ToolTexts.parameter(LSP_GO_TO_DEFINITION_TOOL_NAME, 'line') },
        character: { type: 'number', description: ToolTexts.parameter(LSP_GO_TO_DEFINITION_TOOL_NAME, 'character') },
      },
      required: ['file', 'line', 'character'],
    },
  };

  public constructor(private readonly lsp: LspPort) {}

  /**
   * 执行 lsp_go_to_definition：解析目标位置并委托 LspPort 查询定义。
   * @param call 模型传入的工具调用（含 file / line / character）。
   * @param _context 工具执行上下文（本工具不依赖，保留签名兼容）。
   * @returns 命中定义以 0..n 个 file:line:col 返回；无定义返回提示；LSP 异常返回 ok:false。
   */
  public async handle(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const target = LspToolsShared.parseTarget(call, context.workspaceRoot);
    if ('error' in target) {
      return { callId: call.id, ok: false, error: target.error };
    }
    try {
      const locs = await this.lsp.definition(target.file, target.line, target.character);
      if (locs.length === 0) {
        return { callId: call.id, ok: true, output: `未找到定义` };
      }
      return {
        callId: call.id,
        ok: true,
        output: locs.map(LspToolsShared.renderLocation).join('\n'),
      };
    } catch (error) {
      return {
        callId: call.id,
        ok: false,
        error: `LSP 跳转定义失败: ${String(ErrorMessage.of(error))}`,
      };
    }
  }
}
