
/**
 * @beta
 * 订阅过滤器（`subscriptions/listen` 的 `notifications` 参数）。
 */
export interface McpSubscriptionFilter {
  /** 接收 `notifications/tools/list_changed`。 */
  readonly toolsListChanged?: boolean;
  /** 接收 `notifications/prompts/list_changed`。 */
  readonly promptsListChanged?: boolean;
  /** 接收 `notifications/resources/list_changed`。 */
  readonly resourcesListChanged?: boolean;
  /** 接收这些 URI 的 `notifications/resources/updated`。 */
  readonly resourceSubscriptions?: readonly string[];
}
