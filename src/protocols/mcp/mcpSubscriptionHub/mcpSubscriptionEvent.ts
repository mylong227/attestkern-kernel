
/** 服务端可发布的订阅事件（与过滤器字段一一对应）。 */
export type McpSubscriptionEvent =
  | { readonly kind: 'toolsListChanged' }
  | { readonly kind: 'promptsListChanged' }
  | { readonly kind: 'resourcesListChanged' }
  | { readonly kind: 'resourceUpdated'; readonly uri: string };
