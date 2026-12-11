import type { AgentIdentityPort } from "../../../contracts/ports/runtime/agentIdentity.ts";
import type { DelegationRevocationPort, DelegationTrustStore } from "../../../contracts/ports/runtime/delegation.ts";

/** 子令牌衰减输入。 */
export interface AttenuateDelegationInput {
  readonly agentId: string;
  readonly scopes: readonly string[];
  readonly ttlSeconds?: number | undefined;
  readonly maxCalls?: number | undefined;
  readonly now?: Date | undefined;
  readonly parentSigner?: AgentIdentityPort | undefined;
  readonly childSigner: AgentIdentityPort;
  /** 跨 issuer 父令牌信任根（与 `parentSigner` 二选一）。 */
  readonly parentTrust?: DelegationTrustStore | undefined;
  readonly revocations?: DelegationRevocationPort | undefined;
}
