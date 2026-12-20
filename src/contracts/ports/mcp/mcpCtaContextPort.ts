/**
 * MCP CTA 请求级上下文端口（客户端方向传播）。
 *
 * 与 {@link McpCtaPort}（服务端**验证** `_meta.ctxIsolation`）职责相反：本端口负责客户端
 * 把 CTA 信封放进当前异步上下文，并让 SDK 的 `fetch` 回调读出来附加 `mcp-ctx-isolation` 头。
 *
 * 为什么是端口而非工具类（阶段3步骤3.4-c3-e）：实现持有 `AsyncLocalStorage` 状态，属有状态的
 * 跨请求基础设施。协议层只认本端口，真实实现由组合根装配注入，缺省 no-op 保持无上下文时的
 * 直连行为（CTA 是可选增强，no-op 不是安全绕过——无信封时本就不加头）。
 */
export interface McpCtaContextPort {
  /**
   * 在当前异步上下文里绑定 CTA 信封执行 `fn`。
   * @param attestation CTA 信封（undefined 表示无上下文）。
   * @param fn 待执行函数。
   * @returns 函数结果。
   */
  run<T>(attestation: unknown, fn: () => T): T;
  /**
   * 带上下文的 fetch：当前上下文有信封时附加 `mcp-ctx-isolation` 头。
   * @param input 请求地址。
   * @param init 请求选项。
   * @returns fetch 响应。
   */
  fetch(input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response>;
}
