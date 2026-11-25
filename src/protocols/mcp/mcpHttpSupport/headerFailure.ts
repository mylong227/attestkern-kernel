
/** 头校验失败（HTTP 层直接回 400，不进入服务端分发）。 */
export interface HeaderFailure {
  /** JSON-RPC 错误码。 */
  readonly code: number;
  /** 可读原因。 */
  readonly message: string;
  /** 结构化附加信息。 */
  readonly data?: unknown;
}
