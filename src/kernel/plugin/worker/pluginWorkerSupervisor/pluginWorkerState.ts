
/** Worker 生命周期状态。 */
export type PluginWorkerState =
  'spawned' | 'handshaking' | 'activating' | 'ready' | 'stopping' | 'stopped' | 'failed';
