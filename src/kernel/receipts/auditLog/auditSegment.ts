/** 一段已封存的审计日志及其跨段链边界。 */
export interface AuditSegment {
  readonly index: number;
  readonly file: string;
  readonly firstSeq: number;
  readonly lastSeq: number;
  readonly firstPrev: string;
  readonly lastHash: string;
  readonly size: number;
}
