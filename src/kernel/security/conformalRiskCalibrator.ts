/**
 * Conformal Risk Control 阈值计算器（M45 校准自主性的数学核心，纯静态、零依赖）。
 *
 * ## 数学口径（Conformal Risk Control，可交换性假设下的分布无关保证）
 *
 * 校准单元 = 历史上**到达审批层**的工具调用，二元结果 `adverse`（1 = 审批被拒 /
 * 执行失败 / 下游被策略拦截）。对放行阈值 τ 定义损失
 * `ℓ_i(τ) = adverse_i · 1[score_i < τ]`（**随 τ 单调不减**——阈值越松，不利结果越多）。
 *
 * 选阈值：`τ̂ = Λ 中**最大**的 τ 使 (n/(n+1))·L̂(τ) + 1/(n+1) ≤ α`，其中
 * `L̂(τ) = (1/n)·Σ ℓ_i(τ)`，`Λ` = 校准分的有序去重网格。
 * 对单调不减损失做 CRC 定理的镜像论证（单调不减(τ) ⇔ 单调不减(−τ) 方向上满足
 * CRC 的单调不减前提），得可交换性下的边际保证：
 * **`E[新调用不利 ∧ 被自动放行] ≤ α`**——注意是**联合率**（每调用平均），不是
 * 「被放行调用中的条件不利率」；放行占比低时条件率可高于 α（诚实边界，见类头）。
 *
 * ## 为什么用「最大 τ」而不是「最小 τ」
 *
 * 损失随 τ 递增：τ 越松放行越多、风险越高。预算约束下取**最大**的可满足阈值 =
 * 在保证内尽量放权（最小的可满足 τ 只会放行几乎 nothing，等于不放）。
 *
 * ## fail-closed
 *
 * 结构非法（α 越界 / 分数越界 / 非有限）与保证不可达（n=0、n < minCalibration、
 * 全网格无 τ 满足预算）都返回「不校准」，绝不返回一个没有保证的阈值。
 */

import type { CalibrationUnit } from '../../contracts/ports/security/calibrationUnit.ts';

/** 校准单元契约（M47 起住 contracts；此处再导出保持既有 import 面不变）。 */
export type { CalibrationUnit } from '../../contracts/ports/security/calibrationUnit.ts';

/** 阈值计算结论。 */
export interface CalibrationResult {
  /**
   * 放行阈值（放行判据 `score < threshold`）；仅在 `calibrated === true` 时有意义。
   */
  readonly threshold: number;
  /** 是否拿到了带保证的阈值（false = 不放行，退回原审批路径）。 */
  readonly calibrated: boolean;
  /** 未校准原因（机读；`calibrated === true` 时省略）。 */
  readonly reason?: 'insufficient-calibration' | 'infeasible-budget' | 'invalid-input';
  /** 参与计算的校准单元数（观测）。 */
  readonly unitCount: number;
}

export class ConformalRiskCalibrator {
  private constructor() {}

  /**
   * 计算放行阈值（CRC 镜像；最大可满足网格点）。
   *
   * @param units 该效果类的校准单元（顺序无关；结果确定性）。
   * @param alpha 风险预算（0,1 开区间）。
   * @param minCalibration 最少校准单元数（不足不放权）。
   * @returns 阈值结论；任何不可校准情形都显式给出原因。
   */
  public static threshold(
    units: readonly CalibrationUnit[],
    alpha: number,
    minCalibration: number,
  ): CalibrationResult {
    const count = units.length;
    if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
      return { threshold: 0, calibrated: false, reason: 'invalid-input', unitCount: count };
    }
    if (!Number.isInteger(minCalibration) || minCalibration < 1) {
      return { threshold: 0, calibrated: false, reason: 'invalid-input', unitCount: count };
    }
    for (const unit of units) {
      if (!Number.isFinite(unit.score) || unit.score < 0 || unit.score > 1) {
        return { threshold: 0, calibrated: false, reason: 'invalid-input', unitCount: count };
      }
      if (unit.adverse !== 0 && unit.adverse !== 1) {
        return { threshold: 0, calibrated: false, reason: 'invalid-input', unitCount: count };
      }
    }
    if (count < minCalibration) {
      return {
        threshold: 0,
        calibrated: false,
        reason: 'insufficient-calibration',
        unitCount: count,
      };
    }
    // 网格 = 校准分的有序去重（放行判据 score < τ；τ = 最大分值时放行全部严格低于它者）。
    const grid = [...new Set(units.map((unit) => unit.score))].sort((a, b) => a - b);
    // 预算点单调：L̂(τ) 随 τ 不减 ⇒ 条件满足集是网格的**上段**，
    // 最大满足点 = 从最大网格点向下扫到的第一个满足点。
    //
    // 复杂度：先把单元按分数排序，再对每个网格点滚动累计「严格低于 τ 的不利数」，
    // 从 O(n·grid) 降到 O(n log n + n)。adverse 是整数，累计无浮点漂移，
    // 结果与逐点 reduce 的暴力实现逐位一致（属性判据对拍）。
    const sorted = [...units].sort((a, b) => a.score - b.score);
    const adverseBelowOf = new Array<number>(grid.length);
    let cursor = 0;
    let adverseSoFar = 0;
    for (let index = 0; index < grid.length; index += 1) {
      const tau = grid[index]!;
      while (cursor < sorted.length && sorted[cursor]!.score < tau) {
        adverseSoFar += sorted[cursor]!.adverse;
        cursor += 1;
      }
      adverseBelowOf[index] = adverseSoFar;
    }
    let chosen: number | undefined;
    for (let index = grid.length - 1; index >= 0; index -= 1) {
      const tau = grid[index]!;
      const empirical = adverseBelowOf[index]! / count;
      if ((count / (count + 1)) * empirical + 1 / (count + 1) <= alpha) {
        chosen = tau;
        break;
      }
    }
    if (chosen === undefined) {
      // 全网格（含最紧点 L̂=0 ⇒ 1/(n+1)）都不满足 ⇒ 该预算在此样本量下不可达。
      return {
        threshold: 0,
        calibrated: false,
        reason: 'infeasible-budget',
        unitCount: count,
      };
    }
    return { threshold: chosen, calibrated: true, unitCount: count };
  }
}
