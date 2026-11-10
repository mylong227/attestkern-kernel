import { createHash } from 'node:crypto';
import type {
  DelegationRevocationPort,
  DelegationToken,
  DelegationTrustStore,
  DelegationUsage,
} from '../../../contracts/ports/runtime/delegation.ts';
import type { AgentIdentityPort } from '../../../contracts/ports/runtime/agentIdentity.ts';
import type { AuditDelegationRecord } from '../../../contracts/ports/receipts/auditRecord.ts';
import { DelegationChain } from '../../security/delegationChain.ts';
import { Jcs } from '../../receipts/jcs.ts';
import { KernelTexts } from '../../util/kernelTexts.ts';

/**
 * 工具层委托 scope 判定（从 `StepToolExecutor` 抽出，控制类行数与方法行数预算）。
 *
 * 只回答「这个工具名是否被 token 的 authority.scopes 覆盖」；不做签名/衰减复核
 * （那发生在签发/链复核时）。
 */
export class StepDelegationGate {
  private constructor() {}

  /**
   * 计算拒绝码（执行期验签 + scope + 调用预算）。
   * @param token 当前委托令牌（缺省不约束）。
   * @param toolName 工具名。
   * @param signer 签发者身份（提供时再验签/验有效期）。
   * @param usage 运行时调用预算（放行时递增）。
   * @returns 拒绝码；允许时为 undefined。
   */
  public static denialOf(
    token: DelegationToken | undefined,
    toolName: string,
    signer?: AgentIdentityPort,
    usage?: DelegationUsage,
    trust?: DelegationTrustStore,
    revocations?: DelegationRevocationPort,
  ): string | undefined {
    if (token === undefined) return undefined;
    if (trust !== undefined) {
      if (
        !DelegationChain.verifyWithTrust(token, trust, {
          ...(revocations !== undefined ? { revocations } : {}),
        }).ok
      ) {
        return 'tool.delegation.invalid';
      }
    } else if (signer !== undefined && !DelegationChain.verify(token, signer).ok) {
      return 'tool.delegation.invalid';
    }
    if (!DelegationChain.subsetOf([toolName], token.authority.scopes)) {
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
    const key =
      code === 'tool.delegation.exhausted'
        ? 'delegation.deny.text.2'
        : code === 'tool.delegation.invalid'
          ? 'delegation.deny.text.3'
          : 'delegation.deny.text.1';
    return KernelTexts.get(key, { arg0: toolName });
  }

  /**
   * 构造 AAT delegation 审计记录（每次委托工具调用一条）。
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
      parentAgentId: token.issuerId,
      childAgentId: token.agentId,
      scopeDigest,
      expiresAt: token.expiresAt,
      ...(token.principal !== '' ? { principal: token.principal } : {}),
    };
  }
}
