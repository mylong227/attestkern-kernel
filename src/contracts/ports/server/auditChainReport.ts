/** 审计 JSONL 哈希链校验报告。 */
export interface AuditChainReport {
  readonly ok: boolean | null;
  readonly count: number;
  readonly brokenAt?: number | undefined;
  readonly reason?: string | undefined;
  readonly truncated?: boolean | undefined;
  readonly firstSeq?: number | undefined;
}
