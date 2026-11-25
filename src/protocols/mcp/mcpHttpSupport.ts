/**
 * MCP Streamable HTTP 的**协议/配置辅助层**（从 `mcpHttpServer.ts` 拆出）。
 *
 * 拆出动机：`mcpHttpServer.ts` 的代码行数越过「上帝类」阈值（codeLines > 500），按本仓惯例
 * **抽出职责而不是放宽阈值**。本文件只放「无状态纯方法 + 契约类型」：
 * 配置归一化、路径/媒体类型判断、JSON-RPC 信封归一化、`Mcp-Method`/`Mcp-Name`/版本头校验、
 * CORS 头、监听错误包装与地址读取。HTTP 路由与 socket 生命周期仍留在主类。
 */
export type { HeaderFailure } from "./mcpHttpSupport/headerFailure.ts";
export { McpHttp } from "./mcpHttpSupport/mcpHttp.ts";
export type { McpHttpListenAddress } from "./mcpHttpSupport/mcpHttpListenAddress.ts";
export type { McpHttpServerConfig } from "./mcpHttpSupport/mcpHttpServerConfig.ts";
export type { NormalizedHttpConfig } from "./mcpHttpSupport/normalizedHttpConfig.ts";
