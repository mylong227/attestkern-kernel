
/** 墓碑记录：内容被删除但链保留（AAT tombstone）。 */
export interface AuditTombstoneRecord {
  readonly kind: 'tombstone';
  readonly at: string;
  readonly targetRecordId: string;
  readonly reason: string;
}
