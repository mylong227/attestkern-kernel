
/** 一次实测结果行。 */
export interface DriftRow {
  readonly id: string;
  readonly label: string;
  readonly unit: string;
  readonly actual: number;
  readonly max: number;
  /** 观察指标（只读展示，不参与 problemsOf/预算上调）。 */
  readonly observeOnly?: boolean;
}
