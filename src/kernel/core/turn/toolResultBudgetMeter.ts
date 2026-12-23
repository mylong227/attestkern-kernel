import type { ToolResultBudgetReadout } from '../../../contracts/ports/composition/toolResultBudgetReadout.ts';

/**
 * 工具结果预算计量器（M94）：**回合级**累加器——spill（管线）与 trim/snip（shapers）
 * 两个数据源在回合执行途中记入，回合收尾由 `StepRunner.budgetReadoutOfTurn` 一次性
 * 快照给 `AgentTurnFinalizer` 冲账。
 *
 * 为什么回合级而不是逐步：缓存命中率必须逐步（分母是每请求），预算节省是**累计量**，
 * 回合聚合已足够归因（哨兵呈现「最近回合」+「Σ 累计」）；逐事件历史是事件流的职责
 * （管线日志已逐步落盘），本类不做第二份历史（无冗余纪律）。
 */
export class ToolResultBudgetMeter {
  /** Σ 外溢条数。 */
  private spilledResults = 0;
  /** Σ 外溢节省字节。 */
  private spilledBytesSaved = 0;
  /** Σ 构建期裁剪工具结果条数。 */
  private trimmedToolResults = 0;
  /** Σ 构建期裁剪消息条数。 */
  private trimmedMessages = 0;
  /** Σ 剪掉的旧工具结果条数。 */
  private snippedToolResults = 0;
  /** Σ 构建期节省字符。 */
  private trimmedCharsSaved = 0;

  /** 最新快照（首次 readout() 固化——幂等快照，review-r13 P3-3：防第二个消费者双入 Σ）。 */
  private snapshot: ToolResultBudgetReadout | undefined | null = null;

  /** 纯实例类（有状态），无静态成员。 */
  public constructor() {}

  /**
   * 记录一次外溢（管线 spill 路径调用）。
   * @param bytesSaved 节省字节（原文 − 预览；负值按 0 记——防御性，正常路径恒正）。
   * @returns 无返回值。
   */
  public recordSpill(bytesSaved: number): void {
    this.spilledResults += 1;
    this.spilledBytesSaved += Math.max(0, bytesSaved);
  }

  /**
   * 记录一次构建期削减报告（`ContextShapers` 报告）。
   * @param report 报告（count 与 before/after 字符数）。
   * @returns 无返回值。
   */
  public recordShaperReport(report: {
    readonly trimmedToolResults: number;
    readonly trimmedMessages: number;
    readonly snippedToolResults: number;
    readonly beforeChars: number;
    readonly afterChars: number;
  }): void {
    this.trimmedToolResults += report.trimmedToolResults;
    this.trimmedMessages += report.trimmedMessages;
    this.snippedToolResults += report.snippedToolResults;
    this.trimmedCharsSaved += Math.max(0, report.beforeChars - report.afterChars);
  }

  /**
   * 回合快照（**幂等**——首次调用固化结果，重复调用返回同一对象；单消费者纪律由
   * 结构保证而非约定，review-r13 P3-3。meter 随回合结束被回收，无需 reset）。
   * @returns 读数；本回合零事件为 undefined（absent ≠ 0，与缓存读数同口径）。
   */
  public readout(): ToolResultBudgetReadout | undefined {
    if (this.snapshot !== null) {
      return this.snapshot;
    }
    const hasEvents =
      this.spilledResults > 0 ||
      this.trimmedToolResults > 0 ||
      this.trimmedMessages > 0 ||
      this.snippedToolResults > 0;
    this.snapshot = hasEvents
      ? {
          recordedAtMs: Date.now(),
          ...(this.spilledResults > 0
            ? { spilledResults: this.spilledResults, spilledBytesSaved: this.spilledBytesSaved }
            : {}),
          ...(this.trimmedToolResults > 0 || this.trimmedMessages > 0 || this.snippedToolResults > 0
            ? {
                trimmedToolResults: this.trimmedToolResults,
                trimmedMessages: this.trimmedMessages,
                snippedToolResults: this.snippedToolResults,
                trimmedCharsSaved: this.trimmedCharsSaved,
              }
            : {}),
        }
      : undefined;
    return this.snapshot;
  }
}
