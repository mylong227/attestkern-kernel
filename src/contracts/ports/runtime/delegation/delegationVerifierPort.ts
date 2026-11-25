
/** 只读验签能力（公钥身份；`AgentIdentityPort` 结构性满足）。 */
export interface DelegationVerifierPort {
  runtimeId(): string;
  verify(payload: string, signature: string): boolean;
  /** 可选：SSH 公钥（用于信任根持久化/跨进程分发）。 */
  publicKeySsh?(): string;
}
