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

  /**
   * Wilcoxon 符号秩检验（双尾，正态近似 + 并列秩修正）。
   *
   * 与精确符号检验并列作为配对差异证据：符号检验只数胜负次数，Wilcoxon 还用
   * 差异幅度排序，能发现"赢的次数多但赢得很少"的伪改善。平局不进入秩和；
   * 显著性样本阈值与符号检验共用 minimumN，避免两套口径各自放行。
   */
  public static compareWilcoxonRates(
    baseline: readonly number[],
    candidate: readonly number[],
    alpha: number = PairedSignificanceTest.DEFAULT_ALPHA,
    minimumN = 20,
  ): PairedSignificance {
    const reasons: string[] = [];
    if (!Array.isArray(baseline) || !Array.isArray(candidate) || baseline.length !== candidate.length) {
      reasons.push('LENGTH_MISMATCH');
    }
    if (baseline.length === 0) reasons.push('EMPTY_SAMPLE');
    if (!PairedSignificanceTest.rates(baseline) || !PairedSignificanceTest.rates(candidate)) {
      reasons.push('NOT_RATE');
    }
    if (!PairedSignificanceTest.validAlpha(alpha)) reasons.push('INVALID_ALPHA');
    if (!Number.isInteger(minimumN) || minimumN < 0) reasons.push('INVALID_MINIMUM_N');
    if (reasons.length > 0) {
      return { n: 0, totalPairs: 0, delta: 0, pValue: 1, alpha, significant: false, sufficient: false, reasons };
    }
    const differences = baseline
      .map((value, index) => (candidate[index] as number) - value)
      .filter((value) => value !== 0);
    const n = differences.length;
    const delta =
      candidate.reduce((sum, value) => sum + value, 0) / candidate.length -
      baseline.reduce((sum, value) => sum + value, 0) / baseline.length;
    if (n === 0) {
      return {
        n: 0, totalPairs: baseline.length, delta, pValue: 1, alpha,
        significant: false, sufficient: baseline.length >= minimumN, reasons,
      };
    }
    const ranked = differences
      .map((value, index) => ({ abs: Math.abs(value), positive: value > 0, index }))
      .sort((left, right) => left.abs - right.abs || left.index - right.index);
    let positiveRanks = 0;
    let tieCorrection = 0;
    let cursor = 0;
    while (cursor < n) {
      let end = cursor + 1;
      while (end < n && ranked[end]!.abs === ranked[cursor]!.abs) end += 1;
      const averageRank = (cursor + 1 + end) / 2;
      for (let index = cursor; index < end; index += 1) {
        if (ranked[index]!.positive) positiveRanks += averageRank;
      }
      const ties = end - cursor;
      tieCorrection += (ties * ties * ties - ties) / 48;
      cursor = end;
    }
    const expected = n * (n + 1) / 4;
    const variance = n * (n + 1) * (2 * n + 1) / 24 - tieCorrection;
    const zScore = variance > 0 ? (positiveRanks - expected) / Math.sqrt(variance) : 0;
    const pValue = Math.min(1, 2 * (1 - PairedSignificanceTest.normalCdf(Math.abs(zScore))));
    const sufficient = baseline.length >= minimumN;
    const wins = differences.filter((value) => value > 0).length;
    if (sufficient && pValue < alpha && Math.sign(wins - (n - wins)) !== Math.sign(delta)) {
      reasons.push('SIGN_MEAN_DIRECTION_CONFLICT');
    }
    return {
      n, totalPairs: baseline.length, delta, pValue, alpha,
      significant: sufficient && pValue < alpha, sufficient, reasons,
    };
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

  /** 标准正态分布函数（Abramowitz-Stegun 7.1.26，最大误差 <1e-7，零依赖可复算）。 */
  private static normalCdf(value: number): number {
    const t = 1 / (1 + 0.2316419 * value);
    const density = 0.3989422804014327 * Math.exp(-value * value / 2);
    const polynomial = ((((1.330274429 * t - 1.821255978) * t + 1.781477937) * t
      - 0.356563782) * t + 0.319381530) * t;
    return 1 - density * polynomial;
  }

  /** alpha 必须是 (0,1) 内的有限数。 */
  private static validAlpha(alpha: number): boolean {
    return Number.isFinite(alpha) && alpha > 0 && alpha < 1;
  }
}
