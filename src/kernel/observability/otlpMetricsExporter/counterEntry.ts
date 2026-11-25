import type { MetricAttributeValue } from "./metricAttributeValue.ts";

/** 指标点（内部累计表用）。 */
export interface CounterEntry {
  readonly name: string;
  readonly attributes: Readonly<Record<string, MetricAttributeValue>>;
  value: number;
}
