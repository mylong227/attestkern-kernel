import type { AgentIdentityPort } from '../agentIdentity/agentIdentityPort.ts';
import type { DelegationRevocationPort } from './delegationRevocationPort.ts';
import type { DelegationToken } from './delegationToken.ts';
import type { DelegationTrustStore } from './delegationTrustStore.ts';
import type { DelegationVerdict } from './delegationVerdict.ts';

/**
 * 委托链复核端口（阶段4-d-6-b，ADR-007 第 3 类）：单令牌/跨 issuer 复核与 scope 覆盖判定。
 *
 * 实现（`DelegationChain`，签发用 `node:crypto.randomUUID`、哈希用 `createHash`）由组合根
 * 装配；工具层委托门（core）只认本端口。复核结论是问题码列表（不抛裸异常），语义与
 * `DelegationChain` 逐位同一。
 */
export interface DelegationChainPort {
  /**
   * 单令牌复核（签名/字段/有效期/深度）。
   * @param token 令牌。
   * @param signer 签发者身份。
   * @param options `now` 注入。
   * @returns 结论。
   */
  verify(
    token: DelegationToken,
    signer: AgentIdentityPort,
    options?: { readonly now?: Date | undefined },
  ): DelegationVerdict;

  /**
   * 单令牌跨 issuer 复核（信任根按 kid 解析 + 吊销表）。
   * @param token 令牌。
   * @param trust 信任根。
   * @param options 时钟 / 吊销表。
   * @returns 结论。
   */
  verifyWithTrust(
    token: DelegationToken,
    trust: DelegationTrustStore,
    options?: {
      readonly now?: Date | undefined;
      readonly revocations?: DelegationRevocationPort | undefined;
    },
  ): DelegationVerdict;

  /**
   * 子 scope 是否被父 scope 覆盖。
   * @param child 子 scopes。
   * @param parent 父 scopes。
   * @returns 全覆盖时为 true。
   */
  subsetOf(child: readonly string[], parent: readonly string[]): boolean;
}
