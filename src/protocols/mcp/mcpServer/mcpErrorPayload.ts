
/** 错误响应载荷。 */
export interface McpErrorPayload {
  /** JSON-RPC 错误码。 */
  readonly code: number;
  /** 脱敏后的错误消息。 */
  readonly message: string;
  /** 结构化附加信息。 */
  readonly data?: unknown;
}
