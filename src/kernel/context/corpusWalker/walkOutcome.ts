
/** 遍历结果（如实回报「地图少了一块」的两类原因）。 */
export interface WalkOutcome {
  /** 是否因文件数 / 总字节上限被截断。 */
  readonly truncated: boolean;
  /** 因单文件超过字节上限而未纳入的文件数。 */
  readonly skippedLargeFiles: number;
  /** 纳入文件的字节总数（上限判决与「语料多大」都以此为准）。 */
  readonly totalBytes: number;
}
