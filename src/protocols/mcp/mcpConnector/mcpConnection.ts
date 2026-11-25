import type { McpConnectionHandle } from "../../../contracts/ports/mcp/mcpConnectorPort.ts";

/**
 * @beta
 * 已建立的连接（握手完成）。
 *
 * 2026-10-02 起为 ports 层 {@link McpConnectionHandle} 的别名：client 放宽为
 * {@link McpClientPort}（官方 SDK 适配器同样满足），消费方零改动。
 */
export type McpConnection = McpConnectionHandle;
