/**
 * 可衰减委托链（WIMSE delegation-chain 的可实现子集）。
 *
 * 目标：父 Agent 把「一组工具 scope」委托给子 Agent 时，子权限必须 ⊆ 父权限、主体不变、
 * 过期不晚于父、深度不超限；整条链可离线验签。
 *
 * 诚实边界：不是完整 OAuth/WIMSE 实现（无 `par_hash`/DPoP/授权服务器）；token 只覆盖
 * 「本仓内部派生链」的离线可验部分。
 */

/** 委托权限（工具 scope；`*` 与尾部通配由 `DelegationChain` 解释）。 */
export interface DelegationAuthority {
  readonly scopes: readonly string[];
  /** 最大调用次数（可选；子链不得超过父链）。 */
  readonly maxCalls?: number | undefined;
}

/** 签名信封。 */
export interface DelegationSignature {
  readonly alg: 'Ed25519';
  readonly kid: string;
  /** base64（与 `AgentIdentityPort.sign` 同编码）。 */
  readonly sig: string;
}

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

/** 复核问题码。 */
export type DelegationProblemCode =
  | 'MISSING_FIELD'
  | 'SIGNATURE_INVALID'
  | 'UNTRUSTED_ISSUER'
  | 'REVOKED'
  | 'EXPIRED'
  | 'NOT_YET_VALID'
  | 'DEPTH_EXCEEDED'
  | 'PARENT_HASH_MISMATCH'
  | 'PRINCIPAL_MISMATCH'
  | 'SCOPE_ESCALATION'
  | 'EXPIRY_ESCALATION'
  | 'CALL_BUDGET_ESCALATION';

/** 只读验签能力（公钥身份；`AgentIdentityPort` 结构性满足）。 */
export interface DelegationVerifierPort {
  runtimeId(): string;
  verify(payload: string, signature: string): boolean;
  /** 可选：SSH 公钥（用于信任根持久化/跨进程分发）。 */
  publicKeySsh?(): string;
}

/** 信任根快照（`DelegationTrustRegistry.toJSON`）。 */
export interface DelegationTrustSnapshot {
  readonly issuers: readonly { readonly kid: string; readonly publicKeySsh: string }[];
  readonly revoked: readonly string[];
}

/** 跨 issuer 信任根：kid → 验签身份；查不到即 UNTRUSTED_ISSUER。 */
export interface DelegationTrustStore {
  verifierFor(kid: string): DelegationVerifierPort | undefined;
}

/** 委托吊销表（tokenId → 是否吊销）。 */
export interface DelegationRevocationPort {
  isRevoked(tokenId: string): boolean;
}

/** 单条问题。 */
export interface DelegationProblem {
  readonly code: DelegationProblemCode;
  readonly detail: string;
}

/** 复核结论。 */
export interface DelegationVerdict {
  readonly ok: boolean;
  readonly problems: readonly DelegationProblem[];
}

/** 运行时调用预算（每个 Agent/子代理一份；并发由单线程事件循环串行化）。 */
export interface DelegationUsage {
  used: number;
  readonly maxCalls?: number | undefined;
}
