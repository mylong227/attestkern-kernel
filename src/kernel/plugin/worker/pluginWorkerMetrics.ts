import { PluginWorkerCounters } from './pluginWorkerCounters.ts';
import type { PluginWorkerMetricsSnapshot } from './pluginWorkerMetrics/pluginWorkerMetricsSnapshot.ts';

export type { PluginWorkerMetricsSnapshot } from './pluginWorkerMetrics/pluginWorkerMetricsSnapshot.ts';

/** 旧 /runtime 诊断入口独占进程汇总，按待办 5.5 随宿主迁移退役。 */
const processTotals = new PluginWorkerCounters();

/** 保留原有静态调用方式。清空诊断值不会清空运行中的宿主。 */
export class PluginWorkerMetrics {
  public static record(plugin: string, kind: Parameters<PluginWorkerCounters['record']>[1]): void {
    processTotals.record(plugin, kind);
  }

  public static snapshot(plugin: string): PluginWorkerMetricsSnapshot {
    return processTotals.snapshot(plugin);
  }

  public static all(): Readonly<Record<string, PluginWorkerMetricsSnapshot>> {
    return processTotals.all();
  }

  public static reset(): void {
    processTotals.clear();
  }
}
