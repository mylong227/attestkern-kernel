import type { McpTaskStatus } from "./mcpTaskStatus.ts";

/** 任务快照。 */
export interface McpTaskRecord {
  readonly taskId: string;
  readonly status: McpTaskStatus;
  readonly statusMessage?: string | undefined;
  /** 任务 TTL（毫秒）。 */
  readonly ttlMs?: number | undefined;
  /** 建议轮询间隔（毫秒）。 */
  readonly pollIntervalMs?: number | undefined;
  /** 完成时的最终结果（任意 JSON）。 */
  readonly result?: unknown;
  /** 失败时的错误。 */
  readonly error?: { readonly code: number; readonly message: string } | undefined;
  /** `input_required` 时的输入请求（形状由宿主定义）。 */
  readonly inputRequests?: Readonly<Record<string, unknown>> | undefined;
}
