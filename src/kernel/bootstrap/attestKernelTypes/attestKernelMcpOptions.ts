import type { McpConnectorPort } from "../../../contracts/ports/mcp/mcpConnectorPort.ts";

/** MCP 客户端选项。 */
export interface AttestKernelMcpOptions {
  /** 连接器覆盖（测试/自定义传输）；缺省 SDK 连接器（stdio / Streamable HTTP+SSE + auth）。 */
  readonly connector?: McpConnectorPort | undefined;
  /** 每服务器连接/请求超时（毫秒）。 */
  readonly timeoutMs?: number | undefined;
  /** 允许的服务器白名单（fail-closed；缺省读环境变量/全允许）。 */
  readonly allowedServers?: readonly string[] | undefined;
}
