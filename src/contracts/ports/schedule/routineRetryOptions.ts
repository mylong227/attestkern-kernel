/** 失败重试配置。 */
export interface RoutineRetryOptions {
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly maxAttempts: number;
}
