
/** 审批请求/回答/覆盖记录（与决策分离，禁止事后合并）。 */
export interface AuditApprovalRecord {
  readonly kind: 'approval';
  readonly policySnapshotHash?: string | undefined;
  readonly at: string;
  readonly approvalId: string;
  readonly decisionId: string;
  readonly requestDigest: string;
  readonly phase: 'request' | 'answer' | 'override';
  readonly result: 'pending' | 'approved' | 'rejected' | 'expired' | 'override';
  readonly by?: string | undefined;
  readonly expiresAt?: string | undefined;
  readonly reason?: string | undefined;
}
