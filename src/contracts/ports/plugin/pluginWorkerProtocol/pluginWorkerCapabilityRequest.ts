
/** Worker → 父进程能力调用（等待父进程响应）。 */
export interface PluginWorkerCapabilityRequest {
  readonly v: 1;
  readonly session: string;
  readonly kind: 'cap';
  readonly id: number;
  readonly capability: string;
  readonly method: string;
  readonly params: unknown;
}
