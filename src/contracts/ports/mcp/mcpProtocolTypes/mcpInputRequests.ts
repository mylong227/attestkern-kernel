import type { McpInputRequestSpec } from "./mcpInputRequestSpec.ts";

/**
 * @beta
 * MRTR 输入请求映射（键为服务端分配的 id，值为请求对象）。
 */
export type McpInputRequests = Readonly<Record<string, McpInputRequestSpec>>;
