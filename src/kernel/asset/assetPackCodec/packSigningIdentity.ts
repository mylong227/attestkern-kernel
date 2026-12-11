import type { AgentIdentityPort } from '../../../contracts/ports/runtime/agentIdentity/agentIdentityPort.ts';

/** 签名身份的最小面（既有 `AgentIdentityPort` 结构性满足；只取签名需要的两个成员）。 */
export type PackSigningIdentity = Pick<AgentIdentityPort, 'sign' | 'publicKeySsh' | 'runtimeId'>;
