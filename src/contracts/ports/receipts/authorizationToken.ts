/**
 * 单次授权令牌（AAT §6.4 / Rule Provenance）：一次决策只允许执行一次。
 *
 * 令牌在执行前被 `consume`（持久化 usedAt），重启后仍拒绝复用；这把
 * 「审批一次、重放多次」从运行时约定变成可复核事实。
 */

/** 授权令牌。 */
export interface AuthorizationToken {
  readonly authorizationId: string;
  readonly decisionId: string;
  readonly requestDigest: string;
  readonly policySnapshotHash: string;
  readonly issuedAt: string;
  readonly validUntil: string;
  readonly usedAt?: string | undefined;
}

/** 消费失败问题码。 */
export type AuthorizationProblemCode =
  | 'UNKNOWN'
  | 'REUSED'
  | 'EXPIRED'
  | 'NOT_YET_VALID'
  | 'REQUEST_MISMATCH'
  | 'SNAPSHOT_MISMATCH';

/** 消费结论。 */
export interface AuthorizationVerdict {
  readonly ok: boolean;
  readonly code?: AuthorizationProblemCode | undefined;
  readonly detail?: string | undefined;
}
