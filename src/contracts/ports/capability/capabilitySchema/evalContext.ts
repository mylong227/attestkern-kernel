
/** 评估上下文（类型作者的 `evalContract` 用它决定怎么量）。 */
export interface EvalContext {
  /** 评估器标识（进 `CapabilityRecord.fitness.evaluator` 与审计）。 */
  readonly evaluator: string;
  /**
   * 候选资产所属工况桶键（可选）：分桶口径由类型作者与调度方协商，
   * 注册表只透传不解释（沿 Wave A「工况桶键语义归调用方」的同一决定）。
   */
  readonly bucketKey?: string | undefined;
}
