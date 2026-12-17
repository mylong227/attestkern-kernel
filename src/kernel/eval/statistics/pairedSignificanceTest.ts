import type { PairedSignificance } from '../../../contracts/ports/eval/pairedSignificance.ts';

/**
 * 配对符号检验（exact binomial sign test，双尾）。
 *
 * 同一批任务上对齐比较候选与基线的 0/1 结果：只统计不一致对（discordant pairs），
 * 在零假设 p=0.5 下用精确二项分布算双尾 p 值——不依赖正态近似，小样本也成立，
 * 固定算法无随机数故可复算。平局对（两者相同）不进入检验。
 */
export class PairedSignificanceTest {
  /** 缺省显著性水平。 */
  private static readonly DEFAULT_ALPHA = 0.05;

  /**
   * 比较两组配对结果。
   * @param baseline 基线 0/1 序列。
   * @param candidate 候选 0/1 序列（与基线等长、按下标配对）。
   * @param alpha 显著性水平（缺省 0.05）。
   * @param minimumN 判定样本充足的阈值（缺省 20）。
   * @returns 配对显著性结论；输入非法时 p=1 且不判显著。
   */
  public static compare(
    baseline: readonly number[],
    candidate: readonly number[],
    alpha: number = PairedSignificanceTest.DEFAULT_ALPHA,
    minimumN = 20,
  ): PairedSignificance {
    const reasons: string[] = [];
    if (baseline.length !== candidate.length) reasons.push('LENGTH_MISMATCH');
    if (baseline.length === 0) reasons.push('EMPTY_SAMPLE');
    if (!PairedSignificanceTest.binary(baseline) || !PairedSignificanceTest.binary(candidate)) {
      reasons.push('NOT_BINARY');
    }
    return PairedSignificanceTest.compareNormalized(baseline, candidate, alpha, minimumN, reasons);
  }

  /**
   * 比较两组配对任务的成功率（每个任务可包含多次重复试验）。
   * @param baseline 基线每任务成功率（0..1）。
   * @param candidate 候选每任务成功率（0..1）。
   * @param alpha 显著性水平（缺省 0.05）。
   * @param minimumN 判定样本充足的任务数阈值（缺省 20）。
   * @returns 配对符号检验结论；非 [0,1] 输入 fail-closed。
   */
  public static compareRates(
    baseline: readonly number[],
    candidate: readonly number[],
    alpha: number = PairedSignificanceTest.DEFAULT_ALPHA,
    minimumN = 20,
  ): PairedSignificance {
    const reasons: string[] = [];
    if (baseline.length !== candidate.length) reasons.push('LENGTH_MISMATCH');
    if (baseline.length === 0) reasons.push('EMPTY_SAMPLE');
    if (!PairedSignificanceTest.rates(baseline) || !PairedSignificanceTest.rates(candidate)) {
      reasons.push('NOT_RATE');
    }
    return PairedSignificanceTest.compareNormalized(baseline, candidate, alpha, minimumN, reasons);
  }

  /** 共享的校验后比较实现。 */
  private static compareNormalized(
    baseline: readonly number[],
    candidate: readonly number[],
    alpha: number,
    minimumN: number,
    reasons: string[],
  ): PairedSignificance {
    if (!PairedSignificanceTest.validAlpha(alpha)) reasons.push('INVALID_ALPHA');
    if (!Number.isInteger(minimumN) || minimumN < 0) reasons.push('INVALID_MINIMUM_N');

    if (reasons.length > 0) {
      return { n: 0, totalPairs: 0, delta: 0, pValue: 1, alpha, significant: false, sufficient: false, reasons };
    }

    let wins = 0;
    let losses = 0;
    for (let i = 0; i < baseline.length; i += 1) {
      const delta = (candidate[i] as number) - (baseline[i] as number);
      if (delta > 0) wins += 1;
      else if (delta < 0) losses += 1;
    }
    const n = wins + losses;
    const delta =
      candidate.reduce((sum, value) => sum + value, 0) / candidate.length -
      baseline.reduce((sum, value) => sum + value, 0) / baseline.length;
    const pValue = n === 0 ? 1 : PairedSignificanceTest.twoSided(wins, n);
    const totalPairs = candidate.length;
    const sufficient = totalPairs >= minimumN;
    // 符号检验只检验胜负次数，不能把它的显著性归给方向相反的均值差。
    if (sufficient && pValue < alpha && Math.sign(wins - losses) !== Math.sign(delta)) {
      reasons.push('SIGN_MEAN_DIRECTION_CONFLICT');
    }
    return {
      n,
      totalPairs,
      delta,
      pValue,
      alpha,
      significant: sufficient && n > 0 && pValue < alpha,
      sufficient,
      reasons,
    };
  }

  /** 双尾精确二项：2 * P(X <= min(wins, n-wins))，X~Bin(n,0.5)，夹到 [0,1]。 */
  private static twoSided(wins: number, n: number): number {
    const k = Math.min(wins, n - wins);
    // 对称二项：P(X=i) = C(n,i) / 2^n。先在 log 空间递推到 k，再 exp 累加下尾：
    // n 很大时 0.5^n 会下溢为 0，直接乘递推会把「不显著」误判成 p=0。
    let logTerm = -n * Math.LN2;
    let cumulative = Math.exp(logTerm);
    for (let i = 1; i <= k; i += 1) {
      logTerm += Math.log(n - i + 1) - Math.log(i);
      cumulative += Math.exp(logTerm);
    }
    return Math.min(1, 2 * cumulative);
  }

  /** 全为 0 或 1（空数组视为合法，交给 n=0 分支）。 */
  private static binary(values: readonly number[]): boolean {
    return values.every((value) => value === 0 || value === 1);
  }

  /** 每任务比率必须位于 [0,1]。 */
  private static rates(values: readonly number[]): boolean {
    return values.every((value) => Number.isFinite(value) && value >= 0 && value <= 1);
  }

  /** alpha 必须是 (0,1) 内的有限数。 */
  private static validAlpha(alpha: number): boolean {
    return Number.isFinite(alpha) && alpha > 0 && alpha < 1;
  }
}
