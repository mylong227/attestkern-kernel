
/**
 * 轻量 OTLP/JSON metrics 导出器（OBS-01，2026-10-20）。
 *
 * 与 trace 导出器同一哲学：不引 `@opentelemetry/*`，直接构造规范子集，POST 到 Collector；
 * 无端点时由装配层决定不装。计数是**累计量**（cumulative sum），flush 时整包发送。
 */

/** 指标属性值（只支持字符串/整数，够本仓用）。 */
export type MetricAttributeValue = string | number;
