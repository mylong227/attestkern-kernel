import type { McpSubscriptionFilter } from "../../../contracts/ports/mcp/mcpProtocolTypes.ts";
import type { McpSubscriptionHandlers } from "./mcpSubscriptionHandlers.ts";

/** 在途订阅（ack 前的 Promise 与定时器）。 */
export interface PendingSubscription {
  /** ack 兑现器。 */
  readonly resolve: (filter: McpSubscriptionFilter) => void;
  /** ack 失败器。 */
  readonly reject: (error: Error) => void;
  /** ack 超时定时器。 */
  readonly timer: ReturnType<typeof setTimeout>;
  /** 订阅回调。 */
  readonly handlers: McpSubscriptionHandlers;
  /** 是否已结束。 */
  closed: boolean;
}
