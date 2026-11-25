import { type McpBridgeResult } from "../../../../protocols/mcp/mcpGateway.ts";

/** 桥接结果（逐服务器 + 已注册的本地工具名）。 */
export interface McpServersBridgeReport {
  readonly servers: readonly McpBridgeResult[];
  readonly tools: readonly string[];
}
