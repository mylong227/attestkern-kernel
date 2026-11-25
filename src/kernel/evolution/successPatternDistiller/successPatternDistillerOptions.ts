
/** 蒸馏器选项。 */
export interface SuccessPatternDistillerOptions {
  /** 升格阈值：同一组合至少被观测到这么多次才成候选（默认 3，与失败侧对称）。 */
  readonly frequencyThreshold?: number | undefined;
  /** 观测记录累积上限（默认 512；超出淘汰最旧者）。 */
  readonly maxRecords?: number | undefined;
  /** 候选数上限（默认 64；频次降序取前 N）。 */
  readonly maxCandidates?: number | undefined;
}
