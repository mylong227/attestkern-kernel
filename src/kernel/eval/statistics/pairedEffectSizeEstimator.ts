import type { PairedEffectSize } from '../../../contracts/ports/eval/pairedEffectSize.ts';

/**
 * 配对效应量估计器：给显著性 p 值补上"差异有多大"的幅度证据。
 *
 * - Cohen's dz = 配对差值均值 / 差值样本标准差；无标准差（全平局）时为 0。
 * - Cliff's delta = (wins-losses)/totalPairs，等级支配度，落在 [-1,1]，对幅度缩放不敏感。
 * - 配对 t 检验双尾 p 值：t = mean / (sd/sqrt(n))，df=n-1；用正则化不完全 beta 求尾概率，
 *   零依赖、固定算法可复算；不做正态近似（小样本也成立）。
 * - 两个效应量各给 1000 次确定性 bootstrap 的 95% 分位区间（与 bootstrap 估计器同源 LCG）。
 * 输入非法（长度不等/空/非 [0,1]）时返回全 0 + reasons，绝不伪造有效幅度。
 */
export class PairedEffectSizeEstimator {
  private static readonly RESAMPLES = 1_000;
  private static readonly DEFAULT_SEED = 0x9e3779b9;

  private constructor() {}

  /** 对配对成功率序列估计效应量与区间。 */
  public static estimate(
    baseline: readonly number[],
    candidate: readonly number[],
    seed: number = PairedEffectSizeEstimator.DEFAULT_SEED,
  ): PairedEffectSize {
    const reasons: string[] = [];
    if (!Array.isArray(baseline) || !Array.isArray(candidate) || baseline.length !== candidate.length) {
      reasons.push('LENGTH_MISMATCH');
    }
    if (baseline.length === 0) reasons.push('EMPTY_SAMPLE');
    if (!PairedEffectSizeEstimator.rates(baseline) || !PairedEffectSizeEstimator.rates(candidate)) {
      reasons.push('NOT_RATE');
    }
    if (reasons.length > 0) return PairedEffectSizeEstimator.empty(reasons);

    const differences = baseline.map((value, index) => (candidate[index] as number) - value);
    const n = differences.length;
    const mean = differences.reduce((sum, value) => sum + value, 0) / n;
    const variance = n > 1
      ? differences.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (n - 1)
      : 0;
    const sd = Math.sqrt(variance);
    const cohensDz = sd > 0 ? mean / sd : 0;
    const wins = differences.filter((value) => value > 0).length;
    const losses = differences.filter((value) => value < 0).length;
    const cliffsDelta = (wins - losses) / n;
    const tStatistic = sd > 0 && n > 1 ? mean / (sd / Math.sqrt(n)) : 0;
    const tPValue = n > 1 && sd > 0
      ? PairedEffectSizeEstimator.tTwoSided(tStatistic, n - 1)
      : 1;
    if (n < 2) return {
      cohensDz, cohensDzCI: [cohensDz, cohensDz],
      cliffsDelta, cliffsDeltaCI: [cliffsDelta, cliffsDelta],
      tStatistic, tPValue, n, reasons: ['INSUFFICIENT_FOR_INTERVAL'],
    };
    const random = PairedEffectSizeEstimator.randomOf(seed);
    const dzSamples: number[] = [];
    const deltaSamples: number[] = [];
    for (let round = 0; round < PairedEffectSizeEstimator.RESAMPLES; round += 1) {
      const resample = Array.from({ length: n }, () => differences[Math.floor(random() * n)] as number);
      const sampleMean = resample.reduce((sum, value) => sum + value, 0) / n;
      const sampleVar = resample.reduce((sum, value) => sum + (value - sampleMean) ** 2, 0) / (n - 1);
      const sampleSd = Math.sqrt(sampleVar);
      dzSamples.push(sampleSd > 0 ? sampleMean / sampleSd : 0);
      const sampleWins = resample.filter((value) => value > 0).length;
      const sampleLosses = resample.filter((value) => value < 0).length;
      deltaSamples.push((sampleWins - sampleLosses) / n);
    }
    return {
      cohensDz, cohensDzCI: PairedEffectSizeEstimator.intervalOf(dzSamples),
      cliffsDelta, cliffsDeltaCI: PairedEffectSizeEstimator.intervalOf(deltaSamples),
      tStatistic, tPValue, n, reasons,
    };
  }

  /** 双尾 t 尾概率：p = I_{df/(df+t²)}(df/2, 1/2)，正则化不完全 beta。 */
  private static tTwoSided(t: number, df: number): number {
    const x = df / (df + t * t);
    return Math.min(1, Math.max(0, PairedEffectSizeEstimator.regularizedBeta(x, df / 2, 0.5)));
  }

  /** 连分数（Lentz）求正则化不完全 beta I_x(a,b)。 */
  private static regularizedBeta(x: number, a: number, b: number): number {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    const front = Math.exp(
      PairedEffectSizeEstimator.logGamma(a + b) - PairedEffectSizeEstimator.logGamma(a)
      - PairedEffectSizeEstimator.logGamma(b) + a * Math.log(x) + b * Math.log(1 - x),
    );
    const betacf = PairedEffectSizeEstimator.betaContinuedFraction(x, a, b);
    return x < (a + 1) / (a + b + 2)
      ? front * betacf / a
      : 1 - front * PairedEffectSizeEstimator.betaContinuedFraction(1 - x, b, a) / b;
  }

  /** 不完全 beta 的修正 Lentz 连分数（Numerical Recipes betacf）。 */
  private static betaContinuedFraction(x: number, a: number, b: number): number {
    const tiny = 1e-30;
    const qab = a + b;
    const qap = a + 1;
    const qam = a - 1;
    let c = 1;
    let d = 1 - qab * x / qap;
    if (Math.abs(d) < tiny) d = tiny;
    d = 1 / d;
    let h = d;
    for (let m = 1; m <= 200; m += 1) {
      const m2 = 2 * m;
      let aa = m * (b - m) * x / ((qam + m2) * (a + m2));
      d = 1 + aa * d;
      if (Math.abs(d) < tiny) d = tiny;
      c = 1 + aa / c;
      if (Math.abs(c) < tiny) c = tiny;
      d = 1 / d;
      h *= d * c;
      aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
      d = 1 + aa * d;
      if (Math.abs(d) < tiny) d = tiny;
      c = 1 + aa / c;
      if (Math.abs(c) < tiny) c = tiny;
      d = 1 / d;
      const delta = d * c;
      h *= delta;
      if (Math.abs(delta - 1) < 3e-14) break;
    }
    return h;
  }

  /** Lanczos 近似的 log Gamma（零依赖，供不完全 beta 的归一化常数）。 */
  private static logGamma(value: number): number {
    const coefficients = [
      76.18009172947146, -86.50532032941677, 24.01409824083091,
      -1.231739572450155, 0.001208650973866179, -0.000005395239384953,
    ];
    let y = value;
    const x = value;
    let tmp = x + 5.5;
    tmp -= (x + 0.5) * Math.log(tmp);
    let series = 1.000000000190015;
    for (const coefficient of coefficients) {
      y += 1;
      series += coefficient / y;
    }
    return -tmp + Math.log(2.5066282746310005 * series / x);
  }

  /** 2.5% / 97.5% 分位区间。 */
  private static intervalOf(samples: readonly number[]): readonly [number, number] {
    const sorted = [...samples].sort((left, right) => left - right);
    const low = sorted[Math.floor(0.025 * (sorted.length - 1))] ?? 0;
    const high = sorted[Math.ceil(0.975 * (sorted.length - 1))] ?? 0;
    return [low, high];
  }

  private static rates(values: readonly number[]): boolean {
    return values.every((value) => Number.isFinite(value) && value >= 0 && value <= 1);
  }

  private static randomOf(seed: number): () => number {
    let state = (Number.isFinite(seed) ? Math.trunc(seed) : PairedEffectSizeEstimator.DEFAULT_SEED) >>> 0;
    return (): number => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 0x1_0000_0000;
    };
  }

  private static empty(reasons: readonly string[]): PairedEffectSize {
    return {
      cohensDz: 0, cohensDzCI: [0, 0],
      cliffsDelta: 0, cliffsDeltaCI: [0, 0],
      tStatistic: 0, tPValue: 1, n: 0, reasons,
    };
  }
}
