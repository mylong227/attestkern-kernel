import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import { RECURSION_TOOL_NAMES, TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';
import type { CodeExecutorOptions } from "./codeExecutorTool/codeExecutorOptions.ts";
import { CodeInterpreter } from './codeInterpreter.ts';
export type { CodeExecutorOptions } from "./codeExecutorTool/codeExecutorOptions.ts";

/**
 * @beta
 * 代码执行工具：模型写一段程序一次执行多步工具调用（省 token，PTC 模式）。
 */
export class CodeExecutorTool {
  /** 工具定义。 */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.runCode,
    description: ToolTexts.description(TOOL_NAMES.runCode),
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.runCode, 'code') },
      },
      required: ['code'],
    },
  };

  /** 程序解释器（执行 code 工具提交的程序体）。 */
  private readonly interpreter = new CodeInterpreter();
  /** 程序内禁止调用的工具（治理类 + 递归入口）。 */
  private readonly denied: ReadonlySet<string>;

  public constructor(private readonly options: CodeExecutorOptions) {
    this.denied = new Set(
      options.deniedTools ?? [TOOL_NAMES.rollback, TOOL_NAMES.checkpoint, TOOL_NAMES.runCode, ...RECURSION_TOOL_NAMES],
    );
  }

  /**
   * 执行程序。
   * @param call 工具调用（arguments.code 为待执行程序）
   * @param context 工具上下文（会话 id / 审批门禁入口）
   * @returns 工具结果（输出或错误）
   */
  public async handle(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const code = String(call.arguments['code'] ?? '');
    const result = await this.interpreter.run(code, {
      execute: (inner) => this.executeGated(inner, context),
      // 超时是**硬上限**：到期 terminate 掉沙箱 Worker（见 CodeInterpreter 的模块注释）。
      ...(this.options.timeoutMs !== undefined ? { timeoutMs: this.options.timeoutMs } : {}),
    });
    // 失败原因在 `CodeInterpreter` 里是 `output`（日志/错误/超时文本）。`ContextAssembler`
    // 对 ok=false 只渲染 `error`，若这里不带 error，模型只能看到「未知错误」——
    // 2026-10-23 真实会话 9/27 次失败即此形态。成功仍只给 output，避免多一个空 error 字段。
    return result.ok
      ? { callId: call.id, ok: true, output: result.output }
      : {
          callId: call.id,
          ok: false,
          output: result.output,
          error: result.output || `run_code 执行失败（无输出）`,
        };
  }

  /**
   * 经门禁执行工具调用。
   * @param inner 程序内发起的工具调用
   * @param context 工具上下文
   * @returns 门禁放行后的执行结果；被拒时返回拒绝结果
   */
  private async executeGated(inner: ToolCall, context: ToolContext): Promise<ToolResult> {
    if (this.denied.has(inner.name)) {
      return {
        callId: inner.id,
        ok: false,
        error: `run_code 不得调用治理/递归入口 "${String(inner.name)}"（请显式调用，以保留审批与台账）`,
      };
    }
    context.signal?.throwIfAborted();
    const denied = await this.options.gate.gate(inner, context.sessionId, context.signal);
    context.signal?.throwIfAborted();
    if (denied !== undefined) {
      return denied;
    }
    return this.options.tools.execute(inner, context);
  }
}
