/** 单次尝试记账的分类结果（`CostBudget.charge` 返回，供按模型汇总分列已核与估算）。 */
export interface ChargeResult {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly cached: number;
  readonly cacheWrite: number;
  /** 本次费用（USD）；核对账单时可被真实账单金额覆写。 */
  cost: number;
  saved: number;
  /** 用量端点回传且命中价目表（费用可作已核数字）；估算用量或兜底单价为 false。 */
  trusted: boolean;
}
