import type { McpResourceContent, McpResourceDescriptor, McpResourceTemplate } from "../mcpProtocolTypes.ts";

/**
 * @beta
 * 资源后端端口：MCP 服务端以此把宿主资源（文件、文档、KV 等）暴露为 resources/list + resources/read。
 * 可选；未注入时服务端对 resources/* 返回空列表（符合协议，不伪造数据）。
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
