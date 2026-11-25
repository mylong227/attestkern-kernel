import type { OtlpAttributeValue } from "./otlpAttributeValue.ts";

/** 单个 span（OTLP 子集）。 */
export interface Span {
  readonly traceId: string;
  readonly spanId: string;
  readonly name: string;
  readonly startTimeUnixNano: string;
  readonly endTimeUnixNano: string;
  readonly attributes?: readonly { key: string; value: OtlpAttributeValue }[];
}
