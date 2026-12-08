/**
 * @beta
 * MRTR 中间结果（`resultType:"task"`，MCP Tasks 扩展的回执形态）。
 */
import type { McpTaskRecord } from '../mcpTaskPort/mcpTaskRecord.ts';

/** MRTR 中间结果（`resultType:"task"`）：服务端把调用升级为长任务，客户端走轮询。 */
export interface McpTaskDeferredResult {
  readonly resultType: 'task';
  /** 任务快照（含 taskId / 初始 status / 建议轮询间隔）。 */
  readonly task: McpTaskRecord;
}
