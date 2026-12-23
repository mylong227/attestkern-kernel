import { ErrorMessage } from '../../../../foundation/errorMessage.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import type { LspPort } from '../../../../contracts/ports/tool/lsp/lspPort.ts';
import { LSP_DIAGNOSTICS_TOOL_NAME } from '../../lsp/lspToolNames.ts';
import { LspToolsShared } from './lspToolsShared.ts';
import { LspDiagnosticsRenderer } from './lspDiagnosticsRenderer.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';

/**
 * 模型面工具：取文档诊断（编译 / 类型错误）。
 *
 * 为什么要有它：本仓 LSP 原先只到「导航层」（定义/引用/悬停），`publishDiagnostics`
 * 被显式忽略 ⇒ 模型改完代码拿不到任何编译错误，只能再跑一次构建（而构建在 30s shell 硬顶下
 * 还常常跑不完）。本工具把「改完立刻知道错在哪」这条闭环补上。
 *
 * **诚实优先**：语言服务器是异步推送诊断的，窗口内没收到推送 ≠ 没有错误。
 * 因此 `stale` 报告会被渲染成明确的「不确定」提示，绝不让模型把「没等到」读成「编译通过」
 * （渲染口径统一在 {@link LspDiagnosticsRenderer}，与写后自动回灌逐字一致）。
 */
export class LspDiagnosticsTool {
  /**
   * 工具定义。
   */
  public readonly definition: ToolDefinition = {
    name: LSP_DIAGNOSTICS_TOOL_NAME,
    description: ToolTexts.description(LSP_DIAGNOSTICS_TOOL_NAME),
    parameters: {
      type: 'object',
      properties: {
        file: { type: 'string', description: ToolTexts.parameter(LSP_DIAGNOSTICS_TOOL_NAME, 'file') },
      },
      required: ['file'],
    },
  };

  /**
   * @param lsp LSP 端口（须实现可选的 `diagnostics`；未实现时本工具会给出明确失败）。
   */
  public constructor(private readonly lsp: LspPort) {}

  /**
   * 执行 lsp_diagnostics：委托 LspPort 取诊断并渲染。
   *
   * @param call 模型传入的工具调用（含 file）。
   * @param _context 工具执行上下文（本工具不依赖，保留签名兼容）。
   * @returns 命中时返回诊断清单；无诊断按新鲜度分别渲染；LSP 异常或能力缺失返回 ok:false。
   */
  public async handle(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const file = String(call.arguments['file'] ?? '').trim();
    if (file === '') {
      return { callId: call.id, ok: false, error: `缺少文件参数: file` };
    }
    const outside = LspToolsShared.outsideWorkspace(file, context.workspaceRoot);
    if (outside !== undefined) {
      return { callId: call.id, ok: false, error: outside };
    }
    const diagnose = this.lsp.diagnostics;
    if (diagnose === undefined) {
      return {
        callId: call.id,
        ok: false,
        error: `当前 LSP 适配器不支持诊断（LspPort.diagnostics 未实现）`,
      };
    }
    try {
      const report = await diagnose.call(this.lsp, file);
      return { callId: call.id, ok: true, output: LspDiagnosticsRenderer.render(report) };
    } catch (error) {
      return {
        callId: call.id,
        ok: false,
        error: `LSP 诊断失败: ${String(ErrorMessage.of(error))}`,
      };
    }
  }
}
