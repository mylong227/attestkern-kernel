/** Worker 在所属宿主中的累计读数。旧进程诊断单独汇总，不记录参数或输出。 */
export interface PluginWorkerMetricsSnapshot {
  /** 成功激活次数。 */
  readonly activations: number;
  /** 工具调用次数。 */
  readonly calls: number;
  /** 工具调用失败次数。 */
  readonly failures: number;
  /** Worker 崩溃/超时次数。 */
  readonly crashes: number;
}
