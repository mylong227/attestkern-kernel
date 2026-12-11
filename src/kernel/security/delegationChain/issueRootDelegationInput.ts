import type { AgentIdentityPort } from '../../../contracts/ports/runtime/agentIdentity/agentIdentityPort.ts';

/** 根令牌签发输入。 */
export interface IssueRootDelegationInput {
  readonly principal: string;
  readonly agentId: string;
  readonly scopes: readonly string[];
  readonly maxDepth?: number | undefined;
  readonly ttlSeconds?: number | undefined;
  readonly maxCalls?: number | undefined;
  readonly now?: Date | undefined;
  readonly signer: AgentIdentityPort;
}
