
import type { PluginWorkerMetricsSnapshot } from "./pluginWorkerMetrics/pluginWorkerMetricsSnapshot.ts";
export type { PluginWorkerMetricsSnapshot } from "./pluginWorkerMetrics/pluginWorkerMetricsSnapshot.ts";

/** 进程级 Worker 指标注册表。 */
export class PluginWorkerMetrics {
  /** 插件名 → 计数。 */
  private static readonly counters = new Map<string, PluginWorkerMetricsSnapshot>();

  /**
   * 记录一个事件。
   * @param plugin 插件名。
   * @param kind 事件类型。
   * @returns 无返回值。
   */
  public static record(plugin: string, kind: 'activation' | 'call' | 'failure' | 'crash'): void {
    const current = PluginWorkerMetrics.counters.get(plugin) ?? {
      activations: 0,
      calls: 0,
      failures: 0,
      crashes: 0,
    };
    const next: PluginWorkerMetricsSnapshot = {
      activations: current.activations + (kind === 'activation' ? 1 : 0),
      calls: current.calls + (kind === 'call' ? 1 : 0),
      failures: current.failures + (kind === 'failure' ? 1 : 0),
      crashes: current.crashes + (kind === 'crash' ? 1 : 0),
    };
    PluginWorkerMetrics.counters.set(plugin, next);
  }

  /**
   * 读取单个插件指标。
   * @param plugin 插件名。
   * @returns 快照（无记录时全 0）。
   */
  public static snapshot(plugin: string): PluginWorkerMetricsSnapshot {
    return (
      PluginWorkerMetrics.counters.get(plugin) ?? {
        activations: 0,
        calls: 0,
        failures: 0,
        crashes: 0,
      }
    );
  }

  /**
   * 全部插件指标（诊断/doctor 用）。
   * @returns 插件名 → 快照。
   */
  public static all(): Readonly<Record<string, PluginWorkerMetricsSnapshot>> {
    return Object.fromEntries(PluginWorkerMetrics.counters);
  }

  /**
   * 清空注册表（仅测试用）。
   * @returns 无返回值。
   */
  public static reset(): void {
    PluginWorkerMetrics.counters.clear();
  }
}
