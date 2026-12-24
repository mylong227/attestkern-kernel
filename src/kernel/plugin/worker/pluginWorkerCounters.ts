import type { PluginWorkerMetricsSnapshot } from './pluginWorkerMetrics/pluginWorkerMetricsSnapshot.ts';

const empty: PluginWorkerMetricsSnapshot = Object.freeze({
  activations: 0, calls: 0, failures: 0, crashes: 0,
});

/** 宿主持有的计数表。汇总端只接收事件，不参与本地读数。 */
export class PluginWorkerCounters {
  private readonly counters = new Map<string, PluginWorkerMetricsSnapshot>();

  public constructor(private readonly aggregate?: Pick<PluginWorkerCounters, 'record'>) {}

  public record(plugin: string, kind: 'activation' | 'call' | 'failure' | 'crash'): void {
    const current = this.snapshot(plugin);
    this.counters.set(plugin, Object.freeze({
      activations: current.activations + (kind === 'activation' ? 1 : 0),
      calls: current.calls + (kind === 'call' ? 1 : 0),
      failures: current.failures + (kind === 'failure' ? 1 : 0),
      crashes: current.crashes + (kind === 'crash' ? 1 : 0),
    }));
    this.aggregate?.record(plugin, kind);
  }

  public snapshot(plugin: string): PluginWorkerMetricsSnapshot {
    return this.counters.get(plugin) ?? empty;
  }

  public all(): Readonly<Record<string, PluginWorkerMetricsSnapshot>> {
    return Object.fromEntries(this.counters);
  }

  public clear(): void {
    this.counters.clear();
  }
}
