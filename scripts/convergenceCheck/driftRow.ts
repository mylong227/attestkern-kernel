
/** 一次实测结果行。 */
export interface DriftRow {
  readonly id: string;
  readonly label: string;
  readonly unit: string;
  readonly actual: number;
  readonly max: number;
}
