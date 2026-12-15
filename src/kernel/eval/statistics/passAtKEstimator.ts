import type { PassAtKEstimate } from '../../../contracts/ports/eval/passAtKEstimate.ts';

/**
 * pass@k / pass^k 无偏估计器（τ-bench 口径）。
 *
 * `pass@k = 1 - C(n-c,k)/C(n,k)`（k 次至少一次成功的无偏概率），
 * `pass^k = C(c,k)/C(n,k)`（k 次全部成功的无偏概率，可靠性口径）。
 * 组合数比值用连乘比值算，避免大 n 下二项系数溢出；样本不足或非法输入 fail-closed 退化为 0。
 */
export class PassAtKEstimator {
  /** 缺省判定样本充足的阈值（沿用 BinomialIntervalEstimator 的 30）。 */
  private static readonly MIN_N = 30;

  /**
   * 估计指定 k 的可靠性。
   * @param successes 成功次数（0..n）。
   * @param trials 试验总次数。
   * @param k 重复次数（>=1）。
   * @returns pass@k / pass^k 无偏估计；非法输入返回全 0 且不声称充分。
   */
  public static estimate(successes: number, trials: number, k: number): PassAtKEstimate {
    const passAt1 = trials > 0 ? successes / trials : 0;
    const zero: PassAtKEstimate = { n: trials, successes, passAt1, k, passAtK: 0, passPowK: 0 };
    if (!PassAtKEstimator.valid(successes, trials, k)) return zero;
    if (k > trials) return zero;
    const passAtK = 1 - PassAtKEstimator.combRatio(trials - successes, trials, k);
    const passPowK = successes < k ? 0 : PassAtKEstimator.combRatio(successes, trials, k);
    return {
      n: trials,
      successes,
      passAt1,
      k,
      passAtK: PassAtKEstimator.clamp(passAtK),
      passPowK: PassAtKEstimator.clamp(passPowK),
    };
  }

  /** 样本量是否足以支撑统计结论。 */
  public static sufficient(trials: number): boolean {
    return Number.isInteger(trials) && trials >= PassAtKEstimator.MIN_N;
  }

  /**
   * C(choose, k) / C(total, k) 的稳定计算：连乘 (choose-i)/(total-i)。
   * choose < k 时分子必为 0，直接返回 0（组合数定义）。
   */
  private static combRatio(choose: number, total: number, k: number): number {
    if (choose < k) return 0;
    let ratio = 1;
    for (let i = 0; i < k; i += 1) ratio *= (choose - i) / (total - i);
    return ratio;
  }

  /** 输入合法性：整数、非负、successes<=trials、k>=1。 */
  private static valid(successes: number, trials: number, k: number): boolean {
    return (
      Number.isInteger(trials) && trials >= 0 &&
      Number.isInteger(successes) && successes >= 0 && successes <= trials &&
      Number.isInteger(k) && k >= 1
    );
  }

  /** 夹到 [0,1]，消除浮点尾差（如 1.0000000000000002）。 */
  private static clamp(value: number): number {
    return Math.min(1, Math.max(0, value));
  }
}
