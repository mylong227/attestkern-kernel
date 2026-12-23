
/** 等待选项。 */
export interface LockWaitOptions {
  /** 取消信号：等待中被取消会拒绝 `LockError('aborted')`。 */
  readonly signal?: AbortSignal | undefined;
  /** 最长等待毫秒数；超时拒绝 `LockError('timeout')`。缺省不超时（由调用方保证有界）。 */
  readonly timeoutMs?: number | undefined;
}
