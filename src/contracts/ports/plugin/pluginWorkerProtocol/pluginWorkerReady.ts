
/** 握手完成（Worker → 父）。 */
export interface PluginWorkerReady {
  readonly v: 1;
  readonly kind: 'ready';
  readonly session: string;
  readonly nonce: string;
  readonly pid: number;
  readonly sdk: '1';
}
