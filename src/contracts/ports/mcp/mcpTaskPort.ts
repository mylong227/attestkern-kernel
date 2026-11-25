
export type { McpTaskCreateRequest } from "./mcpTaskPort/mcpTaskCreateRequest.ts";
export type { McpTaskRecord } from "./mcpTaskPort/mcpTaskRecord.ts";
export type { McpTaskStatus } from "./mcpTaskPort/mcpTaskStatus.ts";

import type { McpTaskRecord } from "./mcpTaskPort/mcpTaskRecord.ts";

import type { McpTaskCreateRequest } from "./mcpTaskPort/mcpTaskCreateRequest.ts";

/**
 * 任务端口：宿主实现「哪些工具异步 / 创建 / 查询 / 回填 / 取消」。
 */
export interface McpTaskPort {
  /** 该工具是否走异步任务（false ⇒ 普通 tools/call）。 */
  accepts(toolName: string): boolean;
  create(request: McpTaskCreateRequest): Promise<McpTaskRecord>;
  get(taskId: string): Promise<McpTaskRecord | undefined>;
  update(taskId: string, inputResponses: unknown): Promise<McpTaskRecord | undefined>;
  cancel(taskId: string): Promise<McpTaskRecord | undefined>;
}
