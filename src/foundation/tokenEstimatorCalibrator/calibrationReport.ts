
/** 校准报告。 */
export interface CalibrationReport {
  readonly samples: number;
  /** 相对误差中位数（`|est-actual|/actual`）。 */
  readonly medianErrorPct: number;
  /** 相对误差 p90。 */
  readonly p90ErrorPct: number;
  /** 建议系数（actual/estimated 的中位数；样本不足时为 1）。 */
  readonly factor: number;
}
