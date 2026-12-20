import { type McpServerOptions } from "../mcpServer.ts";

/**
 * HTTP 服务端选项：与 {@link McpServerOptions} 相同，但 `transport` 由本类装配、
 * `host` 经构造第三参数注入（阶段3步骤3.4-c3-f），避免同一门面两处重复要求。
 */
export type McpHttpServerOptions = Omit<McpServerOptions, 'transport' | 'host'>;
