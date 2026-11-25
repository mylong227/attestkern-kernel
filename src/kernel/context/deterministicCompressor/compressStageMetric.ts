
/** 单阶段节省统计。 */
export interface CompressStageMetric {
  readonly stage: string;
  readonly savedBytes: number;
}
