import type { ToolCall } from '../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolErrorCode } from '../../../contracts/ports/tool/tool/toolResult/toolErrorCode.ts';
import type { ToolResultMachineFields } from '../../../contracts/ports/tool/tool/toolResultMachineFields.ts';
import { log } from '../../util/logger.ts';
import type { SessionRecorder } from '../sessionRecorder.ts';
import type { RecordableToolResult } from "./toolCallPairing/recordableToolResult.ts";
import { ToolCallStager } from './toolCallStager.ts';
export type { RecordableToolResult } from "./toolCallPairing/recordableToolResult.ts";

/**
 * 工具调用的「暂存 + 配对」单一真源（从 `StepToolExecutor` 抽出，控制类行数预算）。
 *
 * 职责只有一条：所有 `tool_call` / `tool_result` 的暂存动作都从这里进，
 * 保证「每个 tool_call 必有配对 tool_result」的铁律不因调用点分散而漏。
 * 调度/门禁/执行语义仍在 `StepToolExecutor`，本类不含业务判定。
 */
export class ToolCallPairing {
  /** 批级事件暂存（按 callId 收集、按模型调用序 flush）；异常出口统一 clear。 */
  private readonly stager = new ToolCallStager();

  /**
   * @param recorder 会话记录器（真正落事件）。
   */
  public constructor(private readonly recorder: SessionRecorder) {}

  /**
   * 暂存 tool_call 事件。
   * @param call 工具调用。
   * @returns 无返回值。
   */
  public stageCall(call: ToolCall): void {
    this.stager.stage(call.id, {
      kind: 'toolCall',
      run: () =>
        this.recorder.toolCall(call.id, call.name, call.arguments, call.thinkingSignature ?? call.thoughtSignature),
    });
  }

  /**
   * 暂存失败 tool_result（门禁拒绝 / 解析失败 / 链路异常兜底）。
   * @param call 工具调用。
   * @param text 模型可见的失败原因。
   * @param errorCode 失败的机读码（R4/p03-2/3：门禁拒绝与超时/异常必须可机读，
   *   缺省 undefined ⇒ 旧调用点行为不变，下游按文案兜底）。
   * @returns 无返回值。
   */
  public stageFailure(call: ToolCall, text: string, errorCode?: ToolErrorCode): void {
    this.stager.stage(call.id, {
      kind: 'toolResult',
      run: () =>
        this.recorder.toolResult(
          call.id,
          false,
          undefined,
          text,
          undefined,
          errorCode === undefined ? undefined : { errorCode },
        ),
    });
  }

  /**
   * 暂存真实工具结果（已由结果管线处理过的最终形态）。
   *
   * R4/p03-2：`exitCode`/`errorCode` 随结果透传进事件（metrics 只读事件流）。
   * @param result 最终结果。
   * @param files 附件/文件变更（记录器透传）。
   * @returns 无返回值。
   */
  public stageResult(
    result: RecordableToolResult,
    files?: Parameters<SessionRecorder['toolResult']>[4],
  ): void {
    const machine: ToolResultMachineFields = {
      ...(result.exitCode !== undefined ? { exitCode: result.exitCode } : {}),
      ...(result.errorCode !== undefined ? { errorCode: result.errorCode } : {}),
    };
    this.stager.stage(result.callId, {
      kind: 'toolResult',
      run: () =>
        this.recorder.toolResult(
          result.callId,
          result.ok,
          result.output,
          result.error,
          files,
          machine,
        ),
    });
  }

  /**
   * 暂存回滚墓碑（成功回滚专用：事件流已截断，不能再落普通 tool_result）。
   * @param callId 调用 id。
   * @param ok 回滚是否成功。
   * @param note 墓碑说明。
   * @returns 无返回值。
   */
  public stageRollback(callId: string, ok: boolean, note: string): void {
    // 成功回滚会把事件流截断到检查点：本批在回滚点之前暂存的 tool_call/tool_result
    // 已不属于新历史，必须丢弃（否则批末 flush 会把回滚前的写入写成回滚后的事实）。
    // 失败回滚没有截断，普通配对照常保留。
    if (ok) this.stager.retain(new Set([callId]));
    this.stager.stage(callId, {
      kind: 'rollback',
      run: () => this.recorder.rollback(callId, ok, note),
    });
  }

  /**
   * 拒绝并补配对（tool_call + 失败 tool_result），保证事件流不留孤儿调用。
   * @param call 工具调用。
   * @param text 拒绝原因（模型可见）。
   * @param event 日志事件名。
   * @param errorCode 拒绝的机读码（可选：门禁/委托/解析拒绝据此可机读分类）。
   * @returns 恒 false（调用方直接 return）。
   */
  public reject(call: ToolCall, text: string, event: string, errorCode?: ToolErrorCode): false {
    log.warn(event, { tool: call.name, callId: call.id, error: text });
    this.stageCall(call);
    this.stageFailure(call, text, errorCode);
    return false;
  }

  /**
   * 该调用是否已暂存过 tool_call（静默消失检出用）。
   * @param callId 调用 id。
   * @returns 已暂存时为 true。
   */
  public hasCall(callId: string): boolean {
    return this.stager.hasToolCall(callId);
  }

  /**
   * 该调用是否已暂存过 tool_result（防重复补录用）。
   * @param callId 调用 id。
   * @returns 已暂存时为 true。
   */
  public hasResult(callId: string): boolean {
    return this.stager.hasToolResult(callId);
  }

  /**
   * 按模型调用序 flush 单个调用。
   * @param call 工具调用。
   * @param outcome 成功/失败。
   * @returns 无返回值。
   */
  public flush(call: ToolCall, outcome: 'success' | 'failure'): void {
    this.stager.flush(call, outcome);
  }

  /**
   * 清空全部暂存（异常出口兜底）。
   * @returns 无返回值。
   */
  public clear(): void {
    this.stager.clear();
  }

  /**
   * 取消出口：按模型调用序落盘**已完成**调用的暂存事件。
   *
   * 「已完成」判据双重：在 `completed` 里，或虽未返回但已暂存 tool_result。
   * 只暂存了 tool_call 的调用不写——悬空 tool 消息会让下一轮请求被厂商 400。
   * @param calls 本步模型调用序列（model-order）。
   * @param completed 已完成调用 → 是否成功。
   * @returns 无返回值。
   */
  public flushCompleted(calls: readonly ToolCall[], completed: ReadonlyMap<string, boolean>): void {
    for (const call of calls) {
      const ok = completed.get(call.id);
      if (ok === undefined) {
        if (!this.hasResult(call.id)) {
          continue;
        }
        this.flush(call, 'failure');
        continue;
      }
      this.flush(call, ok ? 'success' : 'failure');
    }
  }
}
