
/** 一条输入回答（id 必须对应请求）。 */
export interface McpInputResponse {
  /** 对应 {@link McpInputRequest.id}。 */
  readonly id: string;
  /** 回答值（字符串/布尔/对象均可，由 server 的 schema 决定）。 */
  readonly value: unknown;
}
