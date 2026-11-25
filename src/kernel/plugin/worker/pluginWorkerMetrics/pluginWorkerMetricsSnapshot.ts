
/**
 * Plugin Worker 运行期指标（ADR-0012）。
 *
 * 为什么不挂在 Supervisor 实例上：Supervisor 已有较多字段/方法（上帝类门禁），指标改为
 * **按插件名的进程级注册表**，任何持有插件名的诊断面都能读到，不需要额外实例引用。
 * 指标只做计数，不含参数/输出，避免泄漏插件数据。
 */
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
