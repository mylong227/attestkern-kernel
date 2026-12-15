import type { BinomialInterval } from '../../../contracts/ports/eval/binomialInterval.ts';

/** 成功率区间估计器：固定种子可复算，不越出 [0,1]。 */
export class BinomialIntervalEstimator {
  private static readonly MIN_SUFFICIENT_N = 30;

  /**
   * @param outcomes 每次运行的 0/1 成功标记。
   * @param minimumN 判定样本充足的阈值（默认 30）。
   */
  public static estimate(
    outcomes: readonly number[],
    minimumN = BinomialIntervalEstimator.MIN_SUFFICIENT_N,
  ): BinomialInterval {
    const n = outcomes.length;
    const successes = outcomes.filter((value) => value === 1).length;
    const passAt1 = n === 0 ? 0 : successes / n;
    if (n < 3) {
      return { n, successes, passAt1, ci95: [passAt1, passAt1], sufficient: n >= minimumN };
    }
    let seed = (0x9e3779b9 ^ Math.imul(n, 2654435761) ^ successes) >>> 0;
    const random = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x1_0000_0000;
    };
    const samples: number[] = [];
    for (let r = 0; r < 2000; r += 1) {
      let sum = 0;
      for (let i = 0; i < n; i += 1) sum += outcomes[Math.floor(random() * n)] as number;
      samples.push(sum / n);
    }
    samples.sort((left, right) => left - right);
    const at = (p: number): number =>
      samples[Math.min(samples.length - 1, Math.max(0, Math.floor(p * samples.length)))] as number;
    return { n, successes, passAt1, ci95: [at(0.025), at(0.975)], sufficient: n >= minimumN };
  }
}
