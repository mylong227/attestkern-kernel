
/** 导出器自观测。 */
export interface OtlpMetricsStats {
  readonly flushes: number;
  readonly dropped: number;
  readonly points: number;
}
