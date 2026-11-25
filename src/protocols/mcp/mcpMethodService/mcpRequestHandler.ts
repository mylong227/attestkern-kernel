import type { ParsedMcpRequestContext } from "../mcpRequestContext.ts";

/** 请求处理器签名。 */
export type McpRequestHandler = (
  params: Record<string, unknown>,
  context: ParsedMcpRequestContext,
) => Promise<unknown>;
