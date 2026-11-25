
/** 最近一次评估（评估器写入，只增不改）。 */
export interface CapabilityFitness {
  /** 基准得分（0..1）。 */
  readonly benchmark: number;
  /** 评估时间（ISO 时间戳，由评估器注入）。 */
  readonly evaluatedAt: string;
  /** 评估器标识（与审计条目对应）。 */
  readonly evaluator: string;
}
