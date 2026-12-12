/**
 * 一次 A2A 调用的路由上下文（2026-12-12 CR5/p26-3）。
 *
 * `tenant` 是**已鉴权**租户（由 `A2aHttpServer` 按令牌推出，或旧行为的命名空间准入）；
 * `signal` 是客户端连接断开信号：中止即把该任务转 CANCELED 并取消内核会话。
 */
export interface A2aCallContext {
  /** 已鉴权租户。 */
  readonly tenant: string;
  /** 客户端断连信号（缺省 = 不跟踪断连）。 */
  readonly signal?: AbortSignal | undefined;
}
