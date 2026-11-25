
/** 解析出的 traceparent 片段。 */
export interface TraceParentParts {
  readonly version: string;
  readonly traceId: string;
  readonly spanId: string;
  readonly flags: string;
}
