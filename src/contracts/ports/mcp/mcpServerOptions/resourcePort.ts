import type { McpResourceDescriptor, McpResourceTemplate } from "../mcpProtocolTypes.ts";
import type { McpResourceValue } from './mcpResourceValue.ts';

/**
 * @beta
 * 资源后端端口：MCP 服务端以此把宿主资源（文件、文档、KV 等）暴露为 resources/list + resources/read。
 * 未注入时不声明 resources 能力，对 resources/* 请求返回 -32601。
 */
export interface ResourcePort {
  readonly name: string;
  list(): Promise<readonly McpResourceDescriptor[]>;
  /** 未找到资源时返回 undefined，服务端统一映射为携带 uri 的参数错误。 */
  read(uri: string): Promise<McpResourceValue | undefined>;
  /**
   * 可选：资源模板（`resources/templates/list`，2026-07-28 的 CacheableResult 方法之一）。
   * 未实现时服务端返回空模板列表（不伪造）。
   * @returns 模板描述列表。
   */
  templates?(): Promise<readonly McpResourceTemplate[]>;
}
