/** 单档时间窗读数（METR 口径：50%/80% 成功率对应的任务时长分界）。 */

/** 单档时间窗读数。 */
export interface TimeHorizonBucket {
  /** 参与统计的样本数（带 humanMinutes 标注且已判定的任务）。 */
  readonly samples: number;
  /** ≥50% 任务成功的时长分界（分钟）；样本不足时 undefined。 */
  readonly p50?: number | undefined;
  /** ≥80% 任务成功的时长分界（分钟）；样本不足时 undefined。 */
  readonly p80?: number | undefined;
}
