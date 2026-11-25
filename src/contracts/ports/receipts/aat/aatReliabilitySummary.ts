
/** 可靠性报告投影（由 `ReliabilityReports.summaryForAat` 生成）。 */
export interface AatReliabilitySummary {
  readonly generatedAt: string;
  readonly sampleSize: number;
  readonly passAt1: number;
  readonly passAtK: boolean;
  readonly passAllK: boolean;
  readonly tokensPerSolved: number | null;
  /** 报告 JCS SHA-256（与报告本体可交叉复核）。 */
  readonly digest: string;
}
