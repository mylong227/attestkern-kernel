import type { McpSubscriptionFilter } from "../../../contracts/ports/mcp/mcpProtocolTypes.ts";
import type { RequestId } from "../../../contracts/ports/server/requestId.ts";
import type { SubscriptionChannel } from "../../../contracts/ports/server/subscriptionChannel.ts";

/** 一条已建立的订阅。 */
export interface ActiveSubscription {
  /** 原始 JSON-RPC 请求 id（同时是 subscriptionId）。 */
  readonly id: RequestId;
  /** 客户端请求的过滤条件（已规整）。 */
  readonly filter: McpSubscriptionFilter;
  /** 该订阅的写入通道。 */
  readonly channel: SubscriptionChannel;
}
