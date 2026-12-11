import { EffectJournal } from '../effectJournal.ts';
import type { ToolCall } from '../../../contracts/ports/tool/tool/toolCall.ts';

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
  public constructor(private readonly journal: EffectJournal | undefined) {}

  /**
   * 执行前写 intent。
   * @param call 工具调用。
   * @param sessionId 会话 ID。
   * @returns 效果 ID；pure/未启用时为 undefined。
   */
  public begin(call: ToolCall, sessionId: string): string | undefined {
    if (this.journal === undefined) return undefined;
    const effectClass = EffectJournal.effectClassOf(call);
    if (effectClass === 'pure') return undefined;
    const effectId = `${sessionId}:${call.id}`;
    if (this.journal.hasIntent(effectId)) return effectId;
    this.journal.recordIntent({
      effectId,
      sessionId,
      toolCallId: call.id,
      toolName: call.name,
      effectClass,
      ...(effectClass === 'idempotent'
        ? { idempotencyKey: EffectJournal.idempotencyKeyOf(call) }
        : {}),
      at: new Date().toISOString(),
    });
    return effectId;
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
