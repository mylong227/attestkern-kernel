
/**
 * @beta
 * 重试策略（#M6，）。
 */
export interface RetryPolicy {
  /** Optional deadline for all attempts and backoff together; unset preserves the caller deadline. */
  readonly maxElapsedMs?: number;
  /** 最大尝试次数（含首次），默认 3。 */
  readonly maxAttempts: number;
  /** 基础退避毫秒，默认 500。第 n 次尝试前等待 ≈ base·2^(n-1)。 */
  readonly baseDelayMs: number;
  /** 单次等待上限毫秒，默认 15000（防止指数爆炸）。 */
  readonly maxDelayMs: number;
  /** 抖动幅度（0~1），实际等待 = 指数值 × (1 ± jitter)；默认 0.1（±10%）。 */
  readonly jitter: number;
}
