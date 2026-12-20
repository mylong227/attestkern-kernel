import type { AgentIdentityPort } from '../../contracts/ports/runtime/agentIdentity/agentIdentityPort.ts';
import type { DelegationChainPort } from '../../contracts/ports/runtime/delegation/delegationChainPort.ts';
import type { DelegationRevocationPort } from '../../contracts/ports/runtime/delegation/delegationRevocationPort.ts';
import type { DelegationToken } from '../../contracts/ports/runtime/delegation/delegationToken.ts';
import type { DelegationTrustStore } from '../../contracts/ports/runtime/delegation/delegationTrustStore.ts';
import type { DelegationVerdict } from '../../contracts/ports/runtime/delegation/delegationVerdict.ts';
import { DelegationChain } from './delegationChain.ts';

/**
 * 委托链复核端口实现（阶段4-d-6-b，ADR-007 第 3 类）：委托 `DelegationChain` 静态口径。
 *
 * 复核语义（问题码列表、fail-closed、`now` 注入）与实现逐位同一；签发路径
 * （`issueRoot`/`attenuate`）不经本端口——那是委托管理面的职责，工具层只复核。
 */
export class DelegationChainVerifier implements DelegationChainPort {
  /** {@inheritdoc DelegationChainPort.verify} */
  public verify(
    token: DelegationToken,
    signer: AgentIdentityPort,
    options: { readonly now?: Date | undefined } = {},
  ): DelegationVerdict {
    return DelegationChain.verify(token, signer, options);
  }

  /** {@inheritdoc DelegationChainPort.verifyWithTrust} */
  public verifyWithTrust(
    token: DelegationToken,
    trust: DelegationTrustStore,
    options: {
      readonly now?: Date | undefined;
      readonly revocations?: DelegationRevocationPort | undefined;
    } = {},
  ): DelegationVerdict {
    return DelegationChain.verifyWithTrust(token, trust, options);
  }

  /** {@inheritdoc DelegationChainPort.subsetOf} */
  public subsetOf(child: readonly string[], parent: readonly string[]): boolean {
    return DelegationChain.subsetOf(child, parent);
  }
}
