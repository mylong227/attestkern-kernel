/**
 * 二项比例的单侧 95% 上界（Wilson score interval）。
 *
 * 为什么需要：属性测试只报「0/N 违反」不够——0 违反不等于 0 概率。Wilson 上界把
 * 「N 次里 0 次失败」翻译成「真实失败率以 95% 置信不超过 X%」，且小样本下比正态近似稳。
 * 纯静态、零依赖、确定性，供评测/属性测试的报告统一口径。
 */
export class BinomialBound {
  private constructor() {}

  /**
   * 单侧 95% Wilson 上界（默认 z=1.96）。
   * @param failures 失败数（0 ≤ failures ≤ trials）。
   * @param trials 样本数（正整数）。
   * @param z 正态分位（缺省 1.96；单侧 95%）。
   * @returns 失败率上界（0..1）。
   */
  public static wilsonUpper(failures: number, trials: number, z = 1.96): number {
    if (!Number.isInteger(trials) || trials < 1) {
      throw new Error(`BinomialBound: trials must be a positive integer (got ${String(trials)})`);
    }
    if (!Number.isInteger(failures) || failures < 0 || failures > trials) {
      throw new Error(`BinomialBound: failures must be within [0, trials] (got ${String(failures)})`);
    }
    if (!Number.isFinite(z) || z <= 0) {
      throw new Error(`BinomialBound: z must be positive (got ${String(z)})`);
    }
    const successes = trials - failures;
    const z2 = z * z;
    const denominator = trials + z2;
    const center = (failures + z2 / 2) / denominator;
    const margin = (z / denominator) * Math.sqrt((successes * failures) / trials + z2 / 4);
    return Math.min(1, center + margin);
  }

  /**
   * rule of three 的保守近似（0 失败时 ≈ 3/trials）。
   * @param trials 样本数（正整数）。
   * @returns 近似上界（0..1）。
   */
  public static ruleOfThree(trials: number): number {
    if (!Number.isInteger(trials) || trials < 1) {
      throw new Error(`BinomialBound: trials must be a positive integer (got ${String(trials)})`);
    }
    return Math.min(1, 3 / trials);
  }
}

