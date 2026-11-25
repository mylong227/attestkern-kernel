
import type { MetricAttributeValue } from "./otlpMetricsExporter/metricAttributeValue.ts";
export type { MetricAttributeValue } from "./otlpMetricsExporter/metricAttributeValue.ts";
export type { OtlpMetricsExporterOptions } from "./otlpMetricsExporter/otlpMetricsExporterOptions.ts";
export type { OtlpMetricsStats } from "./otlpMetricsExporter/otlpMetricsStats.ts";

import type { CounterEntry } from "./otlpMetricsExporter/counterEntry.ts";

import type { OtlpMetricsExporterOptions } from "./otlpMetricsExporter/otlpMetricsExporterOptions.ts";

import type { OtlpMetricsStats } from "./otlpMetricsExporter/otlpMetricsStats.ts";

/**
 * OTLP metrics 导出器：累计计数器 + 批量 flush。
 */
export class OtlpMetricsExporter {
  /** 指标序列（名称 + 属性组合）上限；超限的新序列计入 dropped（2026-11-10 内存审计）。 */
  public static readonly MAX_SERIES = 2048;

  /** 导出器名。 */
  public readonly name = 'otlp-metrics';
  /** Collector metrics 端点。 */
  private readonly endpoint: string;
  /** service.name 资源属性。 */
  private readonly serviceName: string;
  /** fetch 实现（测试可注入）。 */
  private readonly fetchImpl: typeof fetch;
  /** 累计计数表（键 = 指标名 + 属性）。 */
  private readonly counters = new Map<string, CounterEntry>();
  /** 成功 flush 次数（自观测）。 */
  private flushes = 0;
  /** 丢弃的指标点数（自观测）。 */
  private dropped = 0;

  /**
   * @param options 端点与服务名。
   */
  public constructor(options: OtlpMetricsExporterOptions) {
    this.endpoint = options.endpoint;
    this.serviceName = options.serviceName ?? 'omniharness';
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /**
   * 累加一个计数。
   * @param name 指标名（如 `omniharness.tool.calls`）。
   * @param value 增量（默认 1）。
   * @param attributes 属性（键值稳定；同一组合累加）。
   * @returns 无返回值。
   */
  public record(
    name: string,
    value = 1,
    attributes: Record<string, MetricAttributeValue> = {},
  ): void {
    const key = `${name}|${JSON.stringify(attributes)}`;
    const existing = this.counters.get(key);
    if (existing === undefined) {
      // 基数上限（2026-11-10 内存审计）：属性组合若含高基数字段（callId/会话 id），
      // counters 会随调用次数无界增长；超限丢弃并计数，不静默膨胀。
      if (this.counters.size >= OtlpMetricsExporter.MAX_SERIES) {
        this.dropped += 1;
        return;
      }
      this.counters.set(key, { name, attributes, value });
    } else {
      existing.value += value;
    }
  }

  /**
   * 把当前累计量作为一批 OTLP metrics POST 出去。
   * @returns 完成（失败静默，只计数）。
   */
  public async flush(): Promise<void> {
    if (this.counters.size === 0) return;
    const metrics = [...this.counters.values()].map((entry) => ({
      name: entry.name,
      sum: {
        aggregationTemporality: 2,
        isMonotonic: true,
        dataPoints: [
          {
            asInt: String(entry.value),
            timeUnixNano: String(Date.now() * 1_000_000),
            attributes: Object.entries(entry.attributes).map(([key, value]) => ({
              key,
              value:
                typeof value === 'number' ? { intValue: String(value) } : { stringValue: value },
            })),
          },
        ],
      },
    }));
    try {
      const response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          resourceMetrics: [
            {
              resource: {
                attributes: [{ key: 'service.name', value: { stringValue: this.serviceName } }],
              },
              scopeMetrics: [{ scope: { name: 'omniharness' }, metrics }],
            },
          ],
        }),
        signal: AbortSignal.timeout(5_000),
      });
      if (response.ok === false) {
        this.dropped += metrics.length;
      } else {
        this.flushes += 1;
      }
    } catch {
      this.dropped += metrics.length;
    }
  }

  /**
   * 自观测快照。
   * @returns flush/丢弃/指标点数。
   */
  public stats(): OtlpMetricsStats {
    return {
      flushes: this.flushes,
      dropped: this.dropped,
      points: this.counters.size,
    };
  }
}
