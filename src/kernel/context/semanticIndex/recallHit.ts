
/** 召回结果。 */
export interface RecallHit {
  readonly id: string;
  /** 余弦相似度（已 L2 归一化时 ∈ [-1,1]，通常 ≥0）。 */
  readonly score: number;
}
