
/** 工作区网页预览源限制（`limits.preview`）。 */
export interface PreviewLimits {
  /** 收头时限（毫秒）。 */
  readonly headersTimeoutMs: number;
  /** 整段请求时限（毫秒）。 */
  readonly requestTimeoutMs: number;
  /** 并发连接上限（个）。 */
  readonly maxConnections: number;
}
