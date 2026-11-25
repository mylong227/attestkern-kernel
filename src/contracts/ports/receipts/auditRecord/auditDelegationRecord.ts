
/** 委派记录：父 Agent → 子 Agent（AAT 的 delegation）。 */
export interface AuditDelegationRecord {
  readonly kind: 'delegation';
  readonly at: string;
  readonly delegationId: string;
  readonly parentAgentId: string;
  readonly childAgentId: string;
  /** 子权限的 JCS SHA-256（衰减后的 scope）。 */
  readonly scopeDigest: string;
  readonly expiresAt?: string | undefined;
  readonly principal?: string | undefined;
}
