import type { EventPort } from "../../../contracts/ports/runtime/eventPort.ts";
import type { OtlpMetricsExporter } from "../otlpMetricsExporter.ts";

/** 选项。 */
export interface MetricsCollectingEventPortOptions {
  readonly inner: EventPort;
  readonly exporter: OtlpMetricsExporter;
  /** 每 N 个事件 flush 一次（默认 20）。 */
  readonly flushEvery?: number | undefined;
}
