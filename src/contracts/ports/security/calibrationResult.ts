/** 阈值计算结论（阶段4-d-6-b 真源迁 contracts）。 */
export interface CalibrationResult {
  /**
   * 放行阈值（放行判据 `score < threshold`）；仅在 `calibrated === true` 时有意义。
   */
  readonly threshold: number;
  /** 是否拿到了带保证的阈值（false = 不放行，退回原审批路径）。 */
  readonly calibrated: boolean;
  /** 未校准原因（机读；`calibrated === true` 时省略）。 */
  readonly reason?: 'insufficient-calibration' | 'infeasible-budget' | 'invalid-input';
  /** 参与计算的校准单元数（观测）。 */
  readonly unitCount: number;
}
