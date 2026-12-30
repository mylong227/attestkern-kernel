
import type { Ucb1ArmStats } from "./ucb1Bandit/ucb1ArmStats.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';
export type { Ucb1ArmStats } from "./ucb1Bandit/ucb1ArmStats.ts";

/** UCB1 选择器。 */
export class Ucb1Bandit {
  /** 各臂 pull 数。 */
  private readonly pulls: number[];
  /** 各臂奖励和。 */
  private readonly rewards: number[];
  /** 总 pull 数。 */
  private total = 0;

  /**
   * @param armCount 臂数（≥1）。
   */
  public constructor(private readonly armCount: number) {
    if (!Number.isInteger(armCount) || armCount < 1) throw new AttestError(ErrorCode.INVALID_ARGUMENT, `armCount 必须 ≥1`);
    this.pulls = Array.from({ length: armCount }, () => 0);
    this.rewards = Array.from({ length: armCount }, () => 0);
  }

  /**
   * 选择下一个臂下标（冷启动按顺序探索；之后取 UCB 最大，平局取小下标）。
   * @returns 臂下标。
   */
  public select(eligible?: ReadonlySet<number>): number {
    for (let index = 0; index < this.armCount; index += 1) {
      if (eligible && !eligible.has(index)) continue;
      if (this.pulls[index] === 0) return index;
    }
    const logTotal = Math.log(Math.max(1, this.total));
    let best = -1;
    let bestScore = -Infinity;
    for (let index = 0; index < this.armCount; index += 1) {
      if (eligible && !eligible.has(index)) continue;
      const pulls = this.pulls[index]!;
      const mean = this.rewards[index]! / pulls;
      const score = mean + Math.sqrt((2 * logTotal) / pulls);
      if (score > bestScore) {
        bestScore = score;
        best = index;
      }
    }
    if (best < 0) throw new AttestError(ErrorCode.NOT_SUPPORTED, '无可用的模型候选');
    return best;
  }

  /**
   * 记录奖励（夹取到 [0,1]）。
   * @param arm 臂下标。
   * @param reward 奖励（非有限值按 0）。
   * @returns 无返回值。
   */
  public record(arm: number, reward: number): void {
    if (!Number.isInteger(arm) || arm < 0 || arm >= this.armCount) {
      throw new RangeError(`arm=${String(arm)} 越界`);
    }
    const clamped = Number.isFinite(reward) ? Math.min(1, Math.max(0, reward)) : 0;
    // `arm` 已收窄到 [0, armCount)，而两数组长度恒为 armCount ⇒ 下标必命中（`!` 是类型收口）。
    this.pulls[arm] = this.pulls[arm]! + 1;
    this.rewards[arm] = this.rewards[arm]! + clamped;
    this.total += 1;
  }

  /**
   * 某臂统计。
   * @param arm 臂下标。
   * @returns 统计。
   */
  public statsOf(arm: number): Ucb1ArmStats {
    const pulls = this.pulls[arm] ?? 0;
    const rewardSum = this.rewards[arm] ?? 0;
    return { pulls, rewardSum, mean: pulls === 0 ? 0 : rewardSum / pulls };
  }

  /**
   * 总选择次数。
   * @returns 总 pull 数。
   */
  public totalPulls(): number {
    return this.total;
  }
}
