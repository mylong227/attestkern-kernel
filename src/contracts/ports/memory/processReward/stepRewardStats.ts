
/** 步骤级奖励统计（离线校准用）。 */
export interface StepRewardStats {
  /** 有效样本数。 */
  readonly samples: number;
  /** 通过样本数。 */
  readonly passes: number;
  /** 基础通过率。 */
  readonly passRate: number;
  /** 有 noul 的样本数。 */
  readonly withNoul: number;
  /** Brier（无 noul 样本时为 NaN）。 */
  readonly brier: number;
  /** AUC（某一类无 noul 样本时为 NaN）。 */
  readonly auc: number;
  /** meanP(pass) − meanP(fail)（无 noul 时为 NaN）。 */
  readonly lift: number;
}
