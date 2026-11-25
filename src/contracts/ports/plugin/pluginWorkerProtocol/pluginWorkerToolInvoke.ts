
/** 父进程调用 Worker 工具的参数。 */
export interface PluginWorkerToolInvoke {
  readonly callId: string;
  readonly tool: string;
  readonly args: unknown;
  readonly context: { readonly sessionId: string; readonly workspaceRoot: string };
}
