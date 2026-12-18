/** 透明日志条目（inclusion proof 由注入的验证器复核）。 */
export interface SigstoreTlogEntry {
  readonly logIndex: number;
  readonly logId: string;
  readonly inclusionProof: unknown;
  readonly integratedTime: number;
}
