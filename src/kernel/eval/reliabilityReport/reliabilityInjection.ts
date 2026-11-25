
/** 注入/记忆的子报告。 */
export interface ReliabilityInjection {
  readonly recall: number;
  readonly falsePositiveRate: number;
  readonly sampleSize: number;
}
