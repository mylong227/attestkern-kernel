import { type McpServerOptions } from "../mcpServer.ts";

/**
 * HTTP 服务端选项：与 {@link McpServerOptions} 相同，只是 `transport` 由本类装配。
 */
export type McpHttpServerOptions = Omit<McpServerOptions, 'transport'>;
