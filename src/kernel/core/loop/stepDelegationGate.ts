import { createHash } from 'node:crypto';
import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import type { DelegationRevocationPort } from '../../../contracts/ports/runtime/delegation/delegationRevocationPort.ts';
import type { DelegationToken } from '../../../contracts/ports/runtime/delegation/delegationToken.ts';
import type { DelegationTrustStore } from '../../../contracts/ports/runtime/delegation/delegationTrustStore.ts';
import type { DelegationUsage } from '../../../contracts/ports/runtime/delegation/delegationUsage.ts';
import type { AgentIdentityPort } from '../../../contracts/ports/runtime/agentIdentity/agentIdentityPort.ts';
import type { AuditDelegationRecord } from '../../../contracts/ports/receipts/auditRecord.ts';
import type { DelegationChainPort } from '../../../contracts/ports/runtime/delegation/delegationChainPort.ts';
import { Jcs } from '../../../foundation/jcs.ts';

/**
 * 工具层委托 scope 判定（从 `StepToolExecutor` 抽出，控制类行数与方法行数预算）。
 *
 * 只回答「这个工具名是否被 token 的 authority.scopes 覆盖」；不做签名/衰减复核
 * （那发生在签发/链复核时）。复核经组合根装配的 {@link DelegationChainPort}
 * （阶段4-d-6-b，ADR-007）——core 不 import `DelegationChain` 实现。
 */
export class StepDelegationGate {
  // 纯静态类：全部入口均为 static，任何路径都不会实例化，构造器体运行期不可达。
  /* v8 ignore next 1 */
  private constructor() {}

  /**
   * 计算拒绝码（执行期验签 + scope + 调用预算）。
   * @param token 当前委托令牌（缺省不约束）。
   * @param toolName 工具名。
   * @param signer 签发者身份（提供时再验签/验有效期）。
   * @param usage 运行时调用预算（放行时递增）。
   * @param trust 信任根（跨 issuer 复核）。
   * @param revocations 吊销表（可选）。
   * @param chain 委托链复核端口（阶段4-d-6-b：组合根装配；带令牌复核时必注入，缺省 fail-closed）。
   * @returns 拒绝码；允许时为 undefined。
   */
  public static denialOf(
    token: DelegationToken | undefined,
    toolName: string,
    signer?: AgentIdentityPort,
    usage?: DelegationUsage,
    trust?: DelegationTrustStore,
    revocations?: DelegationRevocationPort,
    chain?: DelegationChainPort | undefined,
  ): string | undefined {
    if (token === undefined) return undefined;
    if (chain === undefined) {
      throw new AttestError(
        ErrorCode.NOT_CONFIGURED,
        '携带委托令牌但组合根未装配 delegationChain——core 只认端口，不现场构造委托链实现',
      );
    }
    if (trust !== undefined) {
      if (
        !chain.verifyWithTrust(token, trust, {
          ...(revocations !== undefined ? { revocations } : {}),
        }).ok
      ) {
        return 'tool.delegation.invalid';
      }
    } else if (signer !== undefined && !chain.verify(token, signer).ok) {
      return 'tool.delegation.invalid';
    }
    if (!chain.subsetOf([toolName], token.authority.scopes)) {
      return 'tool.delegation.denied';
    }
    if (
      usage !== undefined &&
      token.authority.maxCalls !== undefined &&
      usage.used >= token.authority.maxCalls
    ) {
      return 'tool.delegation.exhausted';
    }
    if (usage !== undefined) usage.used += 1;
    return undefined;
  }

  /**
   * 拒绝码 → 用户可读文案。
   * @param code `denialOf` 返回的拒绝码。
   * @param toolName 工具名。
   * @returns 本地化文案。
   */
  public static messageOf(code: string, toolName: string): string {
    if (code === 'tool.delegation.exhausted') {
      return `当前委托令牌的调用预算已耗尽（maxCalls），工具 ${toolName} 已拒绝。`;
    }
    if (code === 'tool.delegation.invalid') {
      return `当前委托令牌验签/有效期校验失败，工具 ${toolName} 已拒绝（fail-closed）。`;
    }
    return `工具 ${toolName} 不在当前委托令牌的 authority.scopes 内，已拒绝（委托链收窄）。`;
  }

  /**
   * 构造 AAT delegation 审计记录（每次委托工具调用一条）。
   *
   * R4/p06-2：记录必须带**令牌身份**（`tokenId`）与签名 `kid`，否则审计面无法回溯到
   * 被验签/被吊销的那枚令牌。`delegationId` 仍是「本次调用」的定位锚（`del:<callId>`），
   * 令牌身份另列一栏——两者语义不同，不可互相顶替。
   * @param token 委托令牌。
   * @param callId 工具调用 id。
   * @returns 审计记录。
   */
  public static recordOf(token: DelegationToken, callId: string): AuditDelegationRecord {
    const scopeDigest = createHash('sha256')
      .update(Jcs.serialize(token.authority.scopes), 'utf8')
      .digest('hex');
    return {
      kind: 'delegation',
      at: new Date().toISOString(),
      delegationId: `del:${callId}`,
      delegationTokenId: token.tokenId,
      issuerKid: token.signature.kid,
      parentAgentId: token.issuerId,
      childAgentId: token.agentId,
      scopeDigest,
      expiresAt: token.expiresAt,
      ...(token.principal !== '' ? { principal: token.principal } : {}),
    };
  }
}
