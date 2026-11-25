
/** Worker → 父进程事件（不等待响应）。 */
export interface PluginWorkerEvent {
  readonly v: 1;
  readonly session: string;
  readonly kind: 'evt';
  readonly method: 'tool.register' | 'tool.unregister' | 'cap.call' | 'log' | 'fault' | 'ready';
  readonly params: unknown;
}
