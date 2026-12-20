/** 一个可预算指标：id、展示名、单位与实测函数。 */
export interface DriftMetric {
  readonly id: string;
  readonly label: string;
  readonly unit: string;
  readonly measure: (root: string) => number;
  /** 观察指标：实测仍进报告，但不参与预算阻断/上调判定（阶段5退役体量 KPI）。 */
  readonly observeOnly?: boolean;
}
