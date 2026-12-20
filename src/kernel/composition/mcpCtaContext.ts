/**
 * {@link McpCtaContextPort} 真实实现（阶段3步骤3.4-c3-e）。
 *
 * 持有 `AsyncLocalStorage` 实例（非静态单例）：`run` 与 `fetch` 共享同一 storage，
 * 保证 SDK 的 fetch 回调读到的是同一次 `callTool` 绑定的信封。实例由组合根装配一次，
 * 注入到所有 MCP 连接器/适配器，跨传输实现共享同一份上下文语义——不会出现两套传输
 * 各写一版上下文逻辑的漂移。
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { MCP_CTX_ISOLATION_HEADER } from '../../contracts/ports/mcp/mcpProtocolTypes.ts';
import type { McpCtaContextPort } from '../../contracts/ports/mcp/mcpCtaContextPort.ts';

/** 带 CTA 头传播的 MCP 请求上下文（实例服务，owner = Runtime）。 */
export class McpCtaContext implements McpCtaContextPort {
  /** 请求级 CTA 信封存储（每实例一份，组合根装配唯一实例）。 */
  private readonly storage = new AsyncLocalStorage<unknown>();

  public run<T>(attestation: unknown, fn: () => T): T {
    return this.storage.run(attestation, fn);
  }

  public async fetch(
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> {
    const attestation = this.storage.getStore();
    if (attestation === undefined) return await fetch(input, init);
    const headers = new Headers(init?.headers);
    headers.set(MCP_CTX_ISOLATION_HEADER, JSON.stringify(attestation));
    return await fetch(input, { ...init, headers });
  }
}
