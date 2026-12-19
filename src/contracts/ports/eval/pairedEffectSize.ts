/** 配对效应量结论：幅度指标与区间，回答"差异是否足够大"，与显著性 p 值互补。 */
export interface PairedEffectSize {
  /** 配对差值均值 / 差值样本标准差（Cohen's dz）。 */
  readonly cohensDz: number;
  /** Cohen's dz 的 95% bootstrap 区间。 */
  readonly cohensDzCI: readonly [number, number];
  /** 等级支配度 (wins-losses)/n（Cliff's delta 配对形态，落在 [-1,1]）。 */
  readonly cliffsDelta: number;
  /** Cliff's delta 的 95% bootstrap 区间。 */
  readonly cliffsDeltaCI: readonly [number, number];
  /** 配对 t 统计量（mean / (sd/sqrt(n))）。 */
  readonly tStatistic: number;
  /** 双尾 t 检验 p 值（df=n-1）。 */
  readonly tPValue: number;
  /** 参与估计的配对数。 */
  readonly n: number;
  /** 无法估计的原因（机读短码；为空表示有效）。 */
  readonly reasons: readonly string[];
}
