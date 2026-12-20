import type { McpHttpAssembly } from "../../../protocols/mcpBridge/mcpHttpAssembly.ts";

/** MCP 服务端发布句柄（外部客户端调本内核）。 */
export interface AttestKernelMcpServeHandle {
  /** 协议层服务器（`/health` 与 JSON-RPC 端点）。 */
  readonly server: ReturnType<typeof McpHttpAssembly.create>;
  readonly host: string;
  readonly port: number;
  /** 外部客户端应连接的 JSON-RPC 端点（含 path）。 */
  readonly url: string;
}
