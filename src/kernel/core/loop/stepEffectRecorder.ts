import type { EffectJournalPort } from '../../../contracts/ports/runtime/effectJournal/effectJournalPort.ts';
import type { ToolCall } from '../../../contracts/ports/tool/tool/toolCall.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import { Jcs } from '../../../foundation/jcs.ts';
import { ToolCallPairs } from '../toolCallPairs.ts';
import { ResumeCommandResolver } from '../resumeCommandResolver.ts';

/**
 * 单步效果日志记录器：把 `EffectJournal` 的 begin/finish 细节从 `StepToolExecutor` 抽出。
 *
 * 职责单一：有副作用的调用写 intent，执行结果写 result；纯读/未启用时零成本。
 * 重复 intent/result 幂等跳过（同一调用在重试路径上不会被记两次）。
 */
export class StepEffectRecorder {
  /**
   * @param journal 效果日志（未启用时 undefined）。
   */
  public constructor(private readonly journal: EffectJournalPort | undefined) {}

  /** 审批之前核对整批。已有配对直接保留，不追加第二对，也不再次运行钩子。 */
  public fresh(calls: readonly ToolCall[], history: readonly SessionEvent[], sessionId: string): readonly ToolCall[] {
    const prior = new Map(ToolCallPairs.of(history).pairs().map(pair => [pair.call.callId, pair]));
    const ids = new Set<string>();
    return calls.filter(call => {
      if (!call.id || ids.has(call.id)) throw new AttestError(ErrorCode.CONFLICT, '工具调用身份缺失或同批重复');
      ids.add(call.id);
      const saved = prior.get(call.id);
      const state = this.journal?.dispatchStatus(call, sessionId);
      if (state === 'pending') throw new AttestError(ErrorCode.CONFLICT, '工具执行结果未确认，请先向原执行器对账');
      if (state === 'conflict' || (state === 'completed' && !saved)) {
        throw new AttestError(ErrorCode.CONFLICT, '已有工具执行记录与当前会话不一致，拒绝重复派发');
      }
      if (!saved) return true;
      const original = ResumeCommandResolver.originalCallOf(history, call.id);
      if (!saved.result || saved.call.occurrences !== 1 || original?.name !== call.name
          || Jcs.serialize(original.args) !== Jcs.serialize(call.arguments)) {
        throw new AttestError(ErrorCode.CONFLICT, '工具调用身份冲突或缺少已确认的原始结果');
      }
      return false;
    });
  }

  /**
   * 执行前写 intent。
   * @param call 工具调用。
   * @param sessionId 会话 ID。
   * @returns 效果 ID；pure/未启用时为 undefined。
   */
  public begin(call: ToolCall, sessionId: string): string | undefined {
    return this.journal?.begin(call, sessionId);
  }

  /**
   * 执行后写 result。
   * @param effectId 效果 ID（undefined 时无操作）。
   * @param ok 是否成功。
   * @param detail 失败摘要（可选）。
   * @returns 无返回值。
   */
  public finish(effectId: string | undefined, ok: boolean, detail?: string): void {
    if (effectId === undefined || this.journal === undefined) return;
    if (this.journal.hasResult(effectId)) return;
    this.journal.recordResult(effectId, ok, detail);
  }
}
