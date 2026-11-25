import type { PolicySnapshot } from "../../runtime/policySnapshot.ts";

/** 策略快照记录：会话开始/策略变化时写入。 */
export interface AuditPolicySnapshotRecord {
  readonly kind: 'policy_snapshot';
  /** ISO-8601 时间。 */
  readonly at: string;
  readonly snapshot: PolicySnapshot;
}
