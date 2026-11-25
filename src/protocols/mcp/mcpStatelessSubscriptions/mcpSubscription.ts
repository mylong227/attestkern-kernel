import type { McpSubscriptionFilter } from "../../../contracts/ports/mcp/mcpProtocolTypes.ts";

/** 已建立的订阅句柄。 */
export interface McpSubscription {
  /** subscriptionId（listen 请求的 JSON-RPC id）。 */
  readonly id: number | string;
  /** 服务端 ack 的过滤条件（可能比请求的少）。 */
  readonly acknowledged: McpSubscriptionFilter;
  /**
   * 结束订阅（发 `notifications/cancelled`）。
   * @returns 无返回值。
   */
  close(): void;
}
