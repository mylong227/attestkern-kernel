
/** 父进程 → Worker 请求。 */
export interface PluginWorkerRequest {
  readonly v: 1;
  readonly session: string;
  readonly kind: 'req';
  readonly id: number;
  readonly method:
    | 'plugin.activate'
    | 'plugin.deactivate'
    | 'tool.invoke'
    | 'tool.cancel'
    | 'event.deliver'
    | 'health.ping';
  readonly params: unknown;
}
