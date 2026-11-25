import type { Transport } from "../../../kernel/protocolsSupport.ts";
import type { McpServerRequestHandlers } from "./mcpServerRequestHandlers.ts";

/**
 * @beta
 * MCP 客户端选项。
 */
export interface McpClientOptions {
  readonly transport: Transport;
  /** 请求超时（毫秒，默认 10000）。 */
  readonly timeoutMs?: number | undefined;
  /** 反向请求处理器（缺省 = 客户端不支持服务端发起的方法）。 */
  readonly serverRequests?: McpServerRequestHandlers | undefined;
  /** 客户端名称/版本（进 `initialize` 的 `clientInfo`；缺省 `omniharness-kernel`）。 */
  readonly clientInfo?: { readonly name: string; readonly version: string } | undefined;
}
