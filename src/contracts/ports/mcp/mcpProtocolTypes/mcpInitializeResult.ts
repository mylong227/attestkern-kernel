import type { McpCapabilities } from "./mcpCapabilities.ts";
import type { McpServerInfo } from "./mcpServerInfo.ts";

/**
 * @beta
 * MCP initialize 结果。
 */
export interface McpInitializeResult {
  readonly protocolVersion: string;
  readonly capabilities: McpCapabilities;
  readonly serverInfo: McpServerInfo;
}
