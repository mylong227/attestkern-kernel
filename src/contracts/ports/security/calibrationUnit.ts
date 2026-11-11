/**
 * 校准单元契约（M47）——共形风险控制的**数据形状**，审计包与数学核心共用一份。
 *
 * 放在 contracts：`AuditCalibrationSnapshotRecord` 需要把它写进审计链；
 * 放在 kernel：`ConformalRiskCalibrator` 用它做阈值计算。两处共用同一形状，
 * 避免「审计记录一套、算法一套」的第二份手写。
 */

/** 一个校准单元（一次到达审批层的历史调用）。 */
export interface CalibrationUnit {
  /** 审批前算出的确定性风险分（[0,1]，越大越危险）。 */
  readonly score: number;
  /** 二元结果：1 = 不利（审批被拒/执行失败/下游拦截），0 = 完成。 */
  readonly adverse: 0 | 1;
}
