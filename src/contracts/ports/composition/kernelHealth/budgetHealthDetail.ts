
/** 六分区之一：预算。 */
export interface BudgetHealthDetail extends Record<string, unknown> {
  /** 配置的硬预算（USD）；未配置为 undefined。 */
  readonly limitUsd: number | undefined;
  /** 已花费（BudgetedModel 在位时如实）。 */
  readonly spentUsd: number | undefined;
  /** 剩余（同上）。 */
  readonly remainingUsd: number | undefined;
  /** 全局预算是否已超。 */
  readonly exceeded: boolean | undefined;
}
