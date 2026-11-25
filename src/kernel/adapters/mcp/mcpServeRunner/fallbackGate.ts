import { type McpServerOptions } from "../../../../protocols/mcp/mcpServer.ts";

/** 手写回退服务器的门禁类型（与手写 `McpServerOptions.gate` 同源，避免适配器反向依赖 core）。 */
export type FallbackGate = McpServerOptions['gate'];
