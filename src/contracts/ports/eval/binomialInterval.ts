/** 二项成功率的可复核区间估计（bootstrap percentile）。 */
export interface BinomialInterval {
  readonly n: number;
  readonly successes: number;
  readonly passAt1: number;
  /** bootstrap 95% 置信区间；n<3 退化为点估计。 */
  readonly ci95: readonly [number, number];
  /** 样本量是否足以支撑统计结论。 */
  readonly sufficient: boolean;
}
