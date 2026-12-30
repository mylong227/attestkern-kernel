import type { McpToolObserverPort } from '../../../contracts/ports/mcp/mcpToolObserverPort.ts';
import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import type { ToolCall } from '../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolResult } from '../../../contracts/ports/tool/tool/toolResult.ts';
import type { HostLogger } from '../../../contracts/ports/host/hostLogger.ts';

/**
 * MCP 工具观察者通知器（2026-12-12 CR5 从 `McpMethodService` 拆出）。
 *
 * 拆类理由：`McpMethodService` 已到方法数上限，而「裁决/执行观察 + UTF-8 截断」是
 * 旁路审计关注点，不参与 MCP 方法分派。观察者是旁路：内部异常一律吞掉并记日志，
 * 绝不能把工具调用连同审计一起拖死。
 */
export class McpToolObservationNotifier {
  /**
   * @param observer 观察者（未注入时为 undefined，零开销）。
   * @param sessionId 伪会话 id（外部调用不属于任何 Agent 会话）。
   */
  public constructor(
    private readonly observer: McpToolObserverPort | undefined,
    private readonly sessionId: string,
    private readonly logger: HostLogger,
  ) {}

  /**
   * 记录一次门禁裁决（先于执行）。
   * @param call 工具调用。
   * @param decision 裁决结果。
   * @returns 无返回值（观察者异常不得中断工具调用）。
   */
  public decision(call: ToolCall, decision: 'allow' | 'deny' | 'unavailable'): void {
    if (this.observer === undefined) return;
    try {
      this.observer.decision({
        sessionId: this.sessionId,
        callId: call.id,
        toolName: call.name,
        decision,
        at: new Date().toISOString(),
      });
    } catch (error) {
      if (this.observer.requiresDecisionAudit) throw new AttestError(ErrorCode.NOT_CONFIGURED, 'MCP 决策审计写入失败');
      this.logger.warn('mcp.tool_observer.decision_failed', {
        tool: call.name,
        callId: call.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * 记录一次真实执行（含机读字段，metrics 据此区分命令失败与工具故障）。
   * @param call 工具调用。
   * @param result 工具原始结果。
   * @param output 回给客户端的输出（已按字节上限截断）。
   * @returns 无返回值（观察者异常不得中断工具调用）。
   */
  public execution(
    call: ToolCall,
    result: Pick<ToolResult, 'ok' | 'error' | 'exitCode' | 'errorCode'>,
    output: string | undefined,
  ): void {
    if (this.observer === undefined) return;
    try {
      this.observer.execution({
        sessionId: this.sessionId,
        callId: call.id,
        toolName: call.name,
        args: call.arguments,
        ok: result.ok,
        ...(output !== undefined ? { output } : {}),
        ...(result.error !== undefined ? { error: result.error } : {}),
        ...(result.exitCode !== undefined || result.errorCode !== undefined
          ? {
              machine: {
                ...(result.exitCode !== undefined ? { exitCode: result.exitCode } : {}),
                ...(result.errorCode !== undefined ? { errorCode: result.errorCode } : {}),
              },
            }
          : {}),
        at: new Date().toISOString(),
      });
    } catch (error) {
      this.logger.warn('mcp.tool_observer.execution_failed', {
        tool: call.name,
        callId: call.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * 按 UTF-8 字节截断（不切断多字节序列；孤立替换符在尾部剔除）。
   * @param text 原文本。
   * @param maxBytes 字节上限。
   * @returns 截断后的文本（字节数 ≤ maxBytes）。
   */
  public static truncateUtf8(text: string, maxBytes: number): string {
    const bytes = Buffer.from(text, 'utf8').subarray(0, maxBytes);
    let sliced = bytes.toString('utf8');
    // 截断点落在多字节序列中间时，尾部会留下 U+FFFD；逐个剔除（最多 3 个）。
    while (sliced.endsWith('\uFFFD')) sliced = sliced.slice(0, -1);
    return sliced;
  }
}
