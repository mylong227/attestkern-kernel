import type { McpServersBridge } from "../../../protocols/mcpBridge/mcpServersBridge.ts";

/** MCP 客户端句柄。 */
export interface AttestKernelMcpHandle {
  readonly bridge: McpServersBridge;
  /** 已注册进工具面的远端工具名。 */
  readonly tools: readonly string[];
}
