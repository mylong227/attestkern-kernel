
/** 委派记录：父 Agent → 子 Agent（AAT 的 delegation）。 */
export interface AuditDelegationRecord {
  readonly kind: 'delegation';
  readonly at: string;
  readonly delegationId: string;
  /**
   * 被复核/被吊销的那枚委托令牌 id（`DelegationToken.tokenId`）。
   *
   * R4/p06-2：旧记录只有由 callId 合成的 `delegationId`，审计者拿不到令牌本体，
   * 既不能重算验签，也不能确认它当时是否在吊销表内——「回执链可独立复核」在这条
   * 记录上不成立。改为逐条记录令牌身份后，AAT 可回溯到具体令牌。
   */
  readonly delegationTokenId: string;
  /** 签发者（= 签名 `kid`；与 `issuerId` 不一致的令牌在复核期即被拒）。 */
  readonly issuerKid: string;
  readonly parentAgentId: string;
  readonly childAgentId: string;
  /** 子权限的 JCS SHA-256（衰减后的 scope）。 */
  readonly scopeDigest: string;
  readonly expiresAt?: string | undefined;
  readonly principal?: string | undefined;
}
