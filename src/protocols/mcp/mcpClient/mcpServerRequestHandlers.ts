
/**
 * 服务端 → 客户端反向请求处理器（MCP 2026-07-28：`sampling/createMessage` / `roots/list`）。
 *
 * 为什么需要（2026-11-08 收口）：MCP 的反向请求是**服务端能力**的一半——服务端可以让客户端
 * 代为采样（把 LLM 补全委托给宿主），也可以查询客户端声明的 roots。此前 `McpClient` 一律回
 * `-32601 方法不存在`：客户端永远不会被服务端当成「支持 sampling 的宿主」，该能力面事实上
 * 不可用。现由调用方按需注入；未注入时保持原语义（显式回方法不存在，绝不让对端等到超时）。
 */
export interface McpServerRequestHandlers {
  /** 处理 `sampling/createMessage`（参数原样透传，返回值作为 JSON-RPC result）。 */
  readonly sampling?: ((params: unknown) => Promise<unknown>) | undefined;
  /** 处理 `roots/list`。 */
  readonly roots?: ((params: unknown) => Promise<unknown>) | undefined;
  /** 兜底：其它服务端发起的方法；缺省回 `-32601`。 */
  readonly fallback?: ((method: string, params: unknown) => Promise<unknown>) | undefined;
}
