/** 配对显著性复核结论：同一批样本上候选相对基线的差异是否真实。 */
export interface PairedSignificance {
  /** 不一致对数（候选与基线不同的对数；符号检验的有效样本）。 */
  readonly n: number;
  /** 配对总对数（等长样本数；样本量充分性按此判定）。 */
  readonly totalPairs: number;
  /** 候选成功率 - 基线成功率。 */
  readonly delta: number;
  /** 双尾 p 值（符号检验的精确二项分布；n=0 时为 1）。 */
  readonly pValue: number;
  /** 显著性水平。 */
  readonly alpha: number;
  /** p < alpha 且样本足够时为 true。 */
  readonly significant: boolean;
  /** 样本是否足以支撑结论（n >= minimumN）。 */
  readonly sufficient: boolean;
  /** 无法复核的原因（机读短码；为空表示无问题）。 */
  readonly reasons: readonly string[];
}
