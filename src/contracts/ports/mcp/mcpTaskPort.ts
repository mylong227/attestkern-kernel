/**
 * MCP Tasks 扩展（`io.modelcontextprotocol/tasks`）的最小端口。
 *
 * 服务端只负责协议形状（`resultType:"task"` / `tasks/get` / `tasks/update` / `tasks/cancel`）；
 * 长任务的真实执行、持久化、恢复由宿主实现本端口。
 */

/** 任务状态（草案 lifecycle）。 */
export type McpTaskStatus = 'working' | 'input_required' | 'completed' | 'failed' | 'cancelled';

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

/** 创建任务请求。 */
export interface McpTaskCreateRequest {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  /** CTA 信封（`_meta.ctxIsolation`；宿主任务执行器据此维持污点约束）。 */
  readonly ctxIsolation?: unknown;
}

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
