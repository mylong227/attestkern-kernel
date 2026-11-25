import type { DecompositionDetails } from "./decompositionDetails.ts";

/** 评分结果（`score` 为 0–1，三处全满足时为 1）。 */
export interface DecompositionScore {
  /** required key 覆盖率。 */
  readonly coverage: number;
  /** 超量步骤占比（0 = 未超量）。 */
  readonly redundancy: number;
  /** 依赖契约违规总数（倒置 + 未满足）。 */
  readonly orderViolations: number;
  /**
   * 加权总分：`coverage * 0.6 + redundancyScore * 0.2 + orderScore * 0.2`。
   *
   * 其中 `redundancyScore = max(0, 1 - 超量步数 * 0.5)`、`orderScore` 为 0/1 二元判据，
   * 结果保留三位小数；三处全满足时恒为 1。
   */
  readonly score: number;
  /** 逐条证据。 */
  readonly details: DecompositionDetails;
}
