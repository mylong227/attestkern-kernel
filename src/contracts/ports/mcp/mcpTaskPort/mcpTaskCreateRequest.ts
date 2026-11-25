
/** 创建任务请求。 */
export interface McpTaskCreateRequest {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  /** CTA 信封（`_meta.ctxIsolation`；宿主任务执行器据此维持污点约束）。 */
  readonly ctxIsolation?: unknown;
}
