
/**
 * @beta
 * 一条 MRTR 输入请求（`inputRequests` 的值）。
 */
export interface McpInputRequestSpec {
  /** 输入请求方法（`elicitation/create` / `sampling/createMessage` / `roots/list`）。 */
  readonly method: string;
  /** 方法参数（形状由方法决定）。 */
  readonly params: Readonly<Record<string, unknown>>;
}
