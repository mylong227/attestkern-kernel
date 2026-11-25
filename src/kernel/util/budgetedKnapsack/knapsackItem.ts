
/**
 * 0/1 背包选择器（预算内的最优子集）。
 *
 * ## 为什么不是「按分数从高到低贪心」
 *
 * 贪心在「高价值但很贵」的项上会提前吃掉预算，之后的小项装不进来；而 0/1 背包在当前
 * 规模（技能条数 ≤ 数十、预算 ≤ 1.2 万字符）可以用 **O(n·B)** 动态规划拿到**精确最优**：
 *
 * ```text
 * dp[i][b] = max(dp[i-1][b], dp[i-1][b-w_i] + v_i)
 * ```
 *
 * 规模保护：`n·B > 5e6` 时退回按 `v/w` 贪心（避免一次异常配置把主流程拖住）。
 *
 * @maturity L2 — 真实 0/1 DP + 规模回退；未做多维背包/分数预算
 * @maturityEvidence tests/unit/budgetedKnapsack.test.ts
 */

/** 背包项。 */
export interface KnapsackItem {
  /** 稳定 id（诊断用）。 */
  readonly id: string;
  /** 重量/成本（非负整数）。 */
  readonly weight: number;
  /** 价值。 */
  readonly value: number;
}
