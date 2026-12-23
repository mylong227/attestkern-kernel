import type { ToolResultBudgetReadout, ToolResultBudgetReadoutTotals } from '../../contracts/ports/composition/toolResultBudgetReadout.ts';
import type { ToolResultBudgetReadoutStore } from '../../contracts/ports/composition/toolResultBudgetReadout/toolResultBudgetReadoutStore.ts';

/**
 * 工具结果预算读数台账（M94）：内核级**单槽最新值 + 累计面**（`AgentTurnFinalizer`
 * 回合收尾写、`KernelSentinel` context 分区读）。
 *
 * 与 `ContextCacheReadoutLedger` 同款纪律：哨兵是「当前健康」的观测面，不是历史序列
 * （历史面是事件流；双份历史是冗余）；累计面**只累计带观测值的读数**——零事件回合
 * 不得按 0 混入 Σ（「没发生」≠「发生且为 0」，与缓存读数「未上报 ≠ 0 命中」同源）。
 */
export class ToolResultBudgetLedger implements ToolResultBudgetReadoutStore {
  /** 最新读数（单槽；覆盖式）。 */
  private latestReadout: ToolResultBudgetReadout | undefined;
  /** 累计面（Σ 口径）。 */
  private totalsSnapshot: ToolResultBudgetReadoutTotals | undefined;

  /** 纯实例类（有状态），无静态成员。 */
  public constructor() {}

  /**
   * 记录一次读数（覆盖式 + 累计；浅拷贝入账，不持有调用方对象引用）。
   * @param readout 读数（零事件读数不会进入台账——meter 层已过滤）。
   * @returns 无返回值。
   */
  public record(readout: ToolResultBudgetReadout): void {
    this.latestReadout = { ...readout };
    // 防御性复核（fail-closed 分层第二层）：meter 已过滤零事件，这里仍不信任入参形状。
    const hasObservation =
      readout.spilledResults !== undefined ||
      readout.trimmedToolResults !== undefined ||
      readout.trimmedMessages !== undefined ||
      readout.snippedToolResults !== undefined;
    if (!hasObservation) {
      return;
    }
    const previous = this.totalsSnapshot;
    this.totalsSnapshot = {
      spilledResults: (previous?.spilledResults ?? 0) + (readout.spilledResults ?? 0),
      spilledBytesSaved: (previous?.spilledBytesSaved ?? 0) + (readout.spilledBytesSaved ?? 0),
      trimmedToolResults: (previous?.trimmedToolResults ?? 0) + (readout.trimmedToolResults ?? 0),
      trimmedMessages: (previous?.trimmedMessages ?? 0) + (readout.trimmedMessages ?? 0),
      snippedToolResults: (previous?.snippedToolResults ?? 0) + (readout.snippedToolResults ?? 0),
      trimmedCharsSaved: (previous?.trimmedCharsSaved ?? 0) + (readout.trimmedCharsSaved ?? 0),
    };
  }

  /**
   * 最近一次读数。
   * @returns 读数；从未记录为 undefined。
   */
  public latest(): ToolResultBudgetReadout | undefined {
    return this.latestReadout;
  }

  /**
   * 累计面（Σ 口径）。
   * @returns 累计；从未记录带观测值的读数为 undefined。
   */
  public totals(): ToolResultBudgetReadoutTotals | undefined {
    return this.totalsSnapshot === undefined ? undefined : { ...this.totalsSnapshot };
  }
}
