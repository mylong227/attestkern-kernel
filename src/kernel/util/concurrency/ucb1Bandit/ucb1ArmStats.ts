
/**
 * UCB1 多臂老虎机（Auer et al., 2002）——**有界 regret** 的自适应模型路由。
 *
 * 每次选择：
 *
 * ```text
 * score_i = mean_i + sqrt(2 · ln(N) / n_i)
 * ```
 *
 * `mean_i` 利用已知表现，`sqrt(...)` 是对探索少的手臂的置信上界；冷启动时每个手臂先各试一次。
 * 奖励归一到 [0,1]（本仓用 `success / (1 + latencySeconds)`），失败臂得 0 且会被快速降权，
 * 但上界项保证它不会被永久放弃（非平稳环境可重新探测）。
 *
 * @maturity L2 — 真实 UCB1 选择/奖励累计；未做滑动窗口非平稳重置与上下文分桶
 * @maturityEvidence tests/unit/ucb1Bandit.test.ts
 */

/** 单臂统计。 */
export interface Ucb1ArmStats {
  /** 选择次数。 */
  readonly pulls: number;
  /** 奖励总和。 */
  readonly rewardSum: number;
  /** 平均奖励（0 pulls 时为 0）。 */
  readonly mean: number;
}
