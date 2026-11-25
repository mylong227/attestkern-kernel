import type { EventPort } from "../../../contracts/ports/runtime/eventPort.ts";
import type { TraceExporterPort } from "../otlpTraceExporter.ts";
import { TraceSpanBuilder } from "../traceSpanBuilder.ts";

/** 装饰器选项。 */
export interface TraceCollectingOptions {
  /** 被装饰的事件端口（事件原样透传给它）。 */
  readonly inner: EventPort;
  /** trace 导出器（OTLP 或 no-op）。 */
  readonly exporter: TraceExporterPort;
  /** span 构造器（缺省新建；测试可注入确定性 id 生成器）。 */
  readonly builder?: TraceSpanBuilder | undefined;
}
