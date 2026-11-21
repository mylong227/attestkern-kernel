/**
 * 二项比例上界类型声明（实现见同目录 binomialBound.mjs）。
 */
export declare class BinomialBound {
  private constructor();

  /**
   * 单侧 95% Wilson 上界（默认 z=1.96）。
   * @param failures 失败数（0 ≤ failures ≤ trials）。
   * @param trials 样本数（正整数）。
   * @param z 正态分位（缺省 1.96；单侧 95%）。
   * @returns 失败率上界（0..1）。
   */
  static wilsonUpper(failures: number, trials: number, z?: number): number;

  /**
   * rule of three 的保守近似（0 失败时 ≈ 3/trials）。
   * @param trials 样本数（正整数）。
   * @returns 近似上界（0..1）。
   */
  static ruleOfThree(trials: number): number;
}
