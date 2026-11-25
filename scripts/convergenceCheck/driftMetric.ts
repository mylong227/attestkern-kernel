
/** 一个可预算指标：id、展示名、单位与实测函数。 */
export interface DriftMetric {
  readonly id: string;
  readonly label: string;
  readonly unit: string;
  readonly measure: (root: string) => number;
}
