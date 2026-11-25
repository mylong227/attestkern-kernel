
/** 工具钩子上下文（pre/post 共用）。 */
export interface ToolHookContext {
  readonly sessionId: string;
  readonly toolName: string;
  readonly target: string;
  readonly args: Record<string, unknown>;
}
