import type { DelegationAuthority } from './delegationAuthority.ts';
import type { DelegationSignature } from "./delegationSignature.ts";

/** 一条委托令牌。 */
export interface DelegationToken {
  readonly v: 1;
  readonly tokenId: string;
  /** 签发者 agent id（signer.runtimeId）。 */
  readonly issuerId: string;
  /** 授权主体（人/组织）；整条链必须不变。 */
  readonly principal: string;
  /** 被委托的 agent id。 */
  readonly agentId: string;
  /** 父令牌内容哈希（根为 null）。 */
  readonly parentTokenHash: string | null;
  /** 链深度（根 0）。 */
  readonly depth: number;
  readonly maxDepth: number;
  readonly authority: DelegationAuthority;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly signature: DelegationSignature;
}
