import type { AgentResult } from '../../../contracts/ports/runtime/agent/agentResult.ts';
/** 一轮 prompt 的产出（供 ACP 服务端映射 stopReason）。 */
export interface AcpRunResult extends Pick<AgentResult, 'finalText' | 'steps' | 'verificationState'> {
  /** 是否被取消（取消令牌导致回合中止）。 */
  readonly aborted: boolean;
  /** 是否因步数/token 上限被截断。 */
  readonly truncated: boolean;
}
