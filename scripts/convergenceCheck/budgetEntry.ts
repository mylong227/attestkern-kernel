
/** 单个指标的预算。 */
export interface BudgetEntry {
  /** 允许的最大值；实测不得超过。 */
  readonly max: number;
  /** 预算依据（一句话；只写口径，不写编年史）。 */
  readonly note: string;
}
