
/** 退避计算所需参数（不含 maxAttempts，该字段与退避无关）。 */
export interface BackoffParams {
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly factor: number;
}
