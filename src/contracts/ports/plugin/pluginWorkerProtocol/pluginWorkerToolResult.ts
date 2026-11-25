
/** Worker 返回的工具结果（父进程会再做大小/形状校验）。 */
export interface PluginWorkerToolResult {
  readonly callId: string;
  readonly ok: boolean;
  readonly output?: string;
  readonly error?: string;
}
