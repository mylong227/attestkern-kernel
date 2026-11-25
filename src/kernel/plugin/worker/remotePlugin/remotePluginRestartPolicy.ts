
/** Worker 崩溃后的重启退避策略。 */
export interface RemotePluginRestartPolicy {
  /** 最大重启次数（0 关闭）。 */
  readonly maxAttempts?: number;
  /** 首次退避（毫秒），之后指数增长。 */
  readonly baseDelayMs?: number;
  /** 退避上限（毫秒）。 */
  readonly maxDelayMs?: number;
}
