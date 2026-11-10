import type { ToolCall } from '../../../contracts/ports/tool/tool.ts';
import { TOOL_NAMES } from '../../../contracts/ports/tool/toolNames.ts';

/**
 * 暂存记录动作（m6-replay-deterministic）：闭包 + 类别标记。
 *
 * kind 供成功回滚的墓碑过滤（tool_call/tool_result 丢弃，只落 rollback）。
 */
export interface StagedRecord {
  /** 记录动作类别。 */
  readonly kind: 'toolCall' | 'toolResult' | 'rollback';
  /** 真正落事件的闭包（执行时调用）。 */
  readonly run: () => void;
}

/**
 * 批级事件暂存器：按 callId 收集本批的记录动作，批结束按**模型调用序** flush。
 *
 * 为什么需要暂存：并行批内各调用若在完成瞬间落盘，事件物理顺序 = 完成序——
 * 同一步重放不可字节复现，审计面无法复核「模型给出的调用序」。暂存后由调度器
 * 按 model-order 收齐结果，再逐调用 flush；同一调用的动作保持发生序。
 *
 * 异常安全：任何出口都必须调用 {@link clear}，绝不把动作泄漏到下一批（泄漏=重复落盘）。
 */
export class ToolCallStager {
  /** 调用 id → 本批记录动作（保持发生序）。 */
  private readonly staged = new Map<string, StagedRecord[]>();

  /**
   * 暂存一条记录动作。
   * @param callId 工具调用 id（flush 键）。
   * @param record 待执行记录动作。
   * @returns 无返回值。
   */
  public stage(callId: string, record: StagedRecord): void {
    const list = this.staged.get(callId);
    if (list === undefined) {
      this.staged.set(callId, [record]);
      return;
    }
    list.push(record);
  }

  /**
   * 按模型调用序 flush 单个调用的全部暂存动作。
   *
   * 成功回滚例外：事件流已截断，`tool_call` 前驱不存在——只落墓碑（kind='rollback'），
   * 其余动作丢弃（与 `recordRollbackTombstone` 的契约一致）。
   *
   * @param call 模型发出的调用（flush 键）。
   * @param outcome 该调用的最终结果（成功回滚判定用）。
   * @returns 无返回值。
   */
  public flush(call: ToolCall, outcome: 'success' | 'failure'): void {
    const actions = this.staged.get(call.id);
    if (actions === undefined) {
      return;
    }
    this.staged.delete(call.id);
    const tombstoneOnly = call.name === TOOL_NAMES.rollback && outcome === 'success';
    for (const action of actions) {
      if (tombstoneOnly && action.kind !== 'rollback') {
        continue;
      }
      action.run();
    }
  }

  /**
   * 清空全部暂存（异常出口兜底）。
   * @returns 无返回值。
   */
  public clear(): void {
    this.staged.clear();
  }

  /**
   * 该调用是否已暂存过 tool_result（防重复补录用）。
   * @param callId 工具调用 id。
   * @returns 已暂存成功或失败结果时为 true。
   */
  public hasToolResult(callId: string): boolean {
    return (this.staged.get(callId) ?? []).some((record) => record.kind === 'toolResult');
  }

  /**
   * 该调用是否已暂存过 tool_call（静默消失检出用）。
   * @param callId 工具调用 id。
   * @returns 已暂存 tool_call 时为 true。
   */
  public hasToolCall(callId: string): boolean {
    return (this.staged.get(callId) ?? []).some((record) => record.kind === 'toolCall');
  }
}
