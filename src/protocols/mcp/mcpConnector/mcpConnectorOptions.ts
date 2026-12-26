import type { McpStdioServerOptions } from '../mcpStdioTransport/mcpStdioServerOptions.ts';

/**
 * @beta
 * 连接器选项（stdio 形态）。
 */
export interface McpConnectorOptions extends McpStdioServerOptions {
  readonly timeoutMs?: number | undefined;
}
