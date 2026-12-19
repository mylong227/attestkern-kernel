import type { AttestConfig } from '../../../contracts/ports/config/attestConfig.ts';
import type { CostBudgetConfig } from './costBudgetConfig.ts';
import { costBudgetSlice } from './costBudgetSlice.ts';

/**
 * 成本预算配置的 legacy 投影（阶段 1 过渡）：把旧 `AttestConfig` 上的散点字段
 * 映射为切片输入，再经唯一解析入口产出已解析值。
 *
 * 只读投影：默认值、区间校验全部归 costBudgetSlice；本类只保留一处既有语义兼容——
 * 编程注入的 `costBudgetUsd <= 0` 历史上表示「不启用预算」，投影为 undefined 后由
 * 装配器按「不构造 CostBudget」处理（文件配置仍由 ConfigFieldGuard 拒绝非正数）。
 * 纯计算（无 I/O/环境/时钟），允许静态。
 */
export class CostBudgetProjection {
  private constructor() {}

  /**
   * 正向投影：散点字段 → 切片 raw 输入（保留 `<=0 → undefined` 的既有语义）。
   * 供启动期 composer 组装跨模块快照，与 {@link of} 共用同一份字段映射。
   * @param partial 旧配置（字段仍散落在 AttestConfig 上）。
   * @returns 未解析的切片输入。
   */
  public static rawOf(partial: AttestConfig): Readonly<Record<string, unknown>> {
    const limitUsd = partial.costBudgetUsd;
    return {
      costBudgetUsd: limitUsd !== undefined && limitUsd > 0 ? limitUsd : undefined,
      turnCostEnvelopeUsd: partial.turnCostEnvelopeUsd,
      costBudgetSoftRatio: partial.costBudgetSoftRatio,
      costBudgetOnExceed: partial.costBudgetOnExceed,
    };
  }

  /**
   * 反向写回：已解析切片值 → 散点字段覆盖层（阶段 1 过渡）。
   *
   * 写回的是**已解析值**（已填默认、已校验），下游装配器经 {@link of} 再读时
   * 命中同一 schema 的幂等重解析，解析结果唯一。
   * `costBudgetUsd` 特例：`partial` 显式给了非正数时写回 `parsed` 的 undefined
   * （覆盖掉「不启用预算」的原始值），保持「不构造 CostBudget」语义不变。
   * @param partial 原始配置（用于判断哪些字段确实需要写回）。
   * @param parsed composer 已解析的切片值。
   * @returns 仅含显式配置字段的覆盖层。
   */
  public static apply(
    partial: AttestConfig,
    parsed: CostBudgetConfig,
  ): Partial<AttestConfig> {
    return {
      ...(partial.costBudgetUsd !== undefined ? { costBudgetUsd: parsed.costBudgetUsd } : {}),
      ...(partial.turnCostEnvelopeUsd !== undefined
        ? { turnCostEnvelopeUsd: parsed.turnCostEnvelopeUsd }
        : {}),
      ...(partial.costBudgetSoftRatio !== undefined
        ? { costBudgetSoftRatio: parsed.costBudgetSoftRatio }
        : {}),
      ...(partial.costBudgetOnExceed !== undefined
        ? { costBudgetOnExceed: parsed.costBudgetOnExceed }
        : {}),
    };
  }

  /**
   * 从旧配置投影并解析出成本预算配置。
   * @param partial 旧配置（字段仍散落在 AttestConfig 上）。
   * @returns 已解析的成本预算配置（默认/校验单源）。
   */
  public static of(partial: AttestConfig): CostBudgetConfig {
    return costBudgetSlice.parse(CostBudgetProjection.rawOf(partial));
  }
}
