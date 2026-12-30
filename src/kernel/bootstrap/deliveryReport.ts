import type { AgentResult } from '../../contracts/ports/runtime/agent/agentResult.ts';
import { WorkflowCompletion } from '../../foundation/workflowCompletion.ts';

/** 为只读 SDK 和 CI 生成相同的交付说明。它不重跑命令，不输出事件正文。 */
export class DeliveryReport {
  private constructor() {}

  public static of(result: AgentResult, requirements: {
    readonly verification?: boolean;
    readonly review?: boolean;
  } = {}) {
    const { verification, review } = result;
    const reasons = WorkflowCompletion.reasons(result, requirements, true);
    const exitCode = reasons[0]?.code ?? 0;
    return {
      schemaVersion: 1 as const, sessionId: result.sessionId, exitCode, deliverable: exitCode === 0,
      reasons: reasons.map(entry => entry.reason), persisted: result.persisted ?? null,
      verification: verification?.state ?? 'unknown', review: review?.state ?? 'unknown',
      coverage: review?.coverage ?? 'unknown',
      certificate: result.certificateError !== undefined ? 'error' : result.certificateIssued === true ? 'issued' : 'not-evaluated',
    };
  }

}
