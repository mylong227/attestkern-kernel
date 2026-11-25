
/** 六分区之一：遥测链。 */
export interface TelemetryHealthDetail extends Record<string, unknown> {
  /** 链校验结论（ok/broken/null=旧格式）。 */
  readonly chainOk: boolean | null;
  readonly count: number;
}
