import { AsyncLocalStorage } from 'node:async_hooks';
import { MCP_CTX_ISOLATION_HEADER } from '../../contracts/ports/mcp/mcpProtocolTypes.ts';

/**
 * CTA 请求上下文（AsyncLocalStorage）：`SdkMcpClientAdapter.callTool` 在调用期间放入
 * 信封，SDK HTTP transport 的自定义 fetch 读取并附加 `mcp-ctx-isolation` 头。
 *
 * 为什么用 async-local：SDK 的 `fetch` 回调没有本仓 `ToolContext` 参数，逐请求头只能
 * 通过异步上下文传递；并发调用各自隔离，不共享全局变量。
 */
export class CtaRequestContext {
  private static readonly storage = new AsyncLocalStorage<unknown>();

  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 在 CTA 上下文中执行。
   * @param attestation CTA 信封（undefined 表示无）。
   * @param run 待执行函数。
   * @returns 函数结果。
   */
  public static run<T>(attestation: unknown, run: () => T): T {
    return CtaRequestContext.storage.run(attestation, run);
  }

  /**
   * 当前异步上下文里的 CTA 信封。
   * @returns 信封；无上下文为 undefined。
   */
  public static current(): unknown {
    return CtaRequestContext.storage.getStore();
  }

  /**
   * 带 CTA 头的 fetch：当前上下文有信封时附加 `mcp-ctx-isolation`（JSON）。
   * @param input 请求地址。
   * @param init 请求选项。
   * @returns fetch 响应。
   */
  public static async fetch(
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> {
    const attestation = CtaRequestContext.current();
    if (attestation === undefined) return await fetch(input, init);
    const headers = new Headers(init?.headers);
    headers.set(MCP_CTX_ISOLATION_HEADER, JSON.stringify(attestation));
    return await fetch(input, { ...init, headers });
  }
}
