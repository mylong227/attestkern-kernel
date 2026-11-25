
/** 审计记录种类（本仓内部链；AAT 导出时映射为 action_type / lifecycle event）。 */
export type AuditRecordKind =
  | 'policy_snapshot'
  | 'decision'
  | 'approval'
  | 'delegation'
  | 'heartbeat'
  | 'tombstone'
  | 'context_taint'
  | 'calibration_snapshot';
