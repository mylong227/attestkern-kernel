/**
 * {@link McpCtaContextPort} 缺省实现（阶段3步骤3.4-c3-e）。
 *
 * 无 CTA 信封时的直连行为：`run` 直接执行、`fetch` 不加头。用于组合根之外直接构造
 * connector/adapter 的测试夹具与嵌入方，保持零破坏。无信封时真实实现也不加头，故语义等价，
 * 不是安全绕过（CTA 传播是可选增强，验证仍在服务端 `McpCtaPort`）。
 */
import type { McpCtaContextPort } from './mcpCtaContextPort.ts';

/** 无上下文直连的 CTA 上下文（缺省）。 */
export class NoopMcpCtaContext implements McpCtaContextPort {
  public run<T>(_attestation: unknown, fn: () => T): T {
    return fn();
  }

  public async fetch(
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> {
    return await fetch(input, init);
  }
}
