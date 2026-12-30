import type { McpResourceContent, McpResourceDescriptor, McpResourceTemplate } from "../mcpProtocolTypes.ts";

/**
 * @beta
 * 资源后端端口：MCP 服务端以此把宿主资源（文件、文档、KV 等）暴露为 resources/list + resources/read。
 * 未注入时不声明 resources 能力，对 resources/* 请求返回 -32601。
 */
export interface ResourcePort {
  readonly name: string;
  list(): Promise<readonly McpResourceDescriptor[]>;
  read(uri: string): Promise<McpResourceContent>;
  /**
   * 可选：资源模板（`resources/templates/list`，2026-07-28 的 CacheableResult 方法之一）。
   * 未实现时服务端返回空模板列表（不伪造）。
   * @returns 模板描述列表。
   */
  templates?(): Promise<readonly McpResourceTemplate[]>;
}
