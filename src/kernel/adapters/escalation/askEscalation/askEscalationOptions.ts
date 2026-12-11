import type { EscalationDecision } from '../../../../contracts/ports/runtime/escalation/escalationDecision.ts';
import type { EscalationRequest } from '../../../../contracts/ports/runtime/escalation/escalationRequest.ts';

/** 询问式升级审批选项。 */
export interface AskEscalationOptions {
  /** 交互裁决器：交人工/TTY/LLM 判断 escalate 还是 abort。 */
  readonly askHandler: (request: EscalationRequest) => Promise<EscalationDecision>;
}
