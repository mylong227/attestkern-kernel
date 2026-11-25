
/** W3C trace 载体（至少含 traceparent）。 */
export interface McpTraceCarrier {
  /** `00-<32hex trace-id>-<16hex span-id>-<2hex flags>`。 */
  readonly traceparent: string;
  /** W3C tracestate（可缺省）。 */
  readonly tracestate?: string | undefined;
  /** W3C baggage（可缺省）。 */
  readonly baggage?: string | undefined;
}
