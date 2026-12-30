import type { AgentResult } from '../../contracts/ports/runtime/agent/agentResult.ts';
import { WorkflowCompletion } from '../../foundation/workflowCompletion.ts';
import { VerificationScope } from '../../foundation/verificationScope.ts';
import type { VerificationPlan } from '../../contracts/ports/runtime/completionGate/verificationPlan.ts';

/** 为只读 SDK 和 CI 生成相同的交付说明。它不重跑命令，不输出事件正文。 */
export class DeliveryReport {
  private constructor() {}

  public static of(result: AgentResult, requirements: {
    readonly verification?: boolean;
    readonly review?: boolean;
    readonly plan?: VerificationPlan;
  } = {}) {
    const { verification, review } = result;
    const { plan } = requirements;
    const reasons = WorkflowCompletion.reasons(result, {
      verification: plan !== undefined || requirements.verification === true,
      review: requirements.review === true,
    }, true);
    if (plan !== undefined && !reasons.length && !DeliveryReport.matchesPlan(verification, plan)) {
      reasons.push({ code: 10, reason: 'verification-required' });
    }
    const exitCode = reasons[0]?.code ?? 0;
    return {
      schemaVersion: 1 as const, sessionId: result.sessionId, exitCode, deliverable: exitCode === 0,
      reasons: reasons.map(entry => entry.reason), persisted: result.persisted ?? null,
      verification: verification?.state ?? 'unknown', review: review?.state ?? 'unknown',
      coverage: review?.coverage ?? 'unknown',
      certificate: result.certificateError !== undefined ? 'error' : result.certificateIssued === true ? 'issued' : 'not-evaluated',
    };
  }

  private static matchesPlan(summary: AgentResult['verification'], plan: VerificationPlan): boolean {
    if (!plan.planId || plan.schemaVersion !== 1 || plan.gaps.length || summary?.planId !== plan.planId
        || summary.requiredChecks !== plan.checks.length) return false;
    const expected = VerificationScope.planned(plan.planId, plan.checks);
    if (expected.coverageId !== summary.coverageId) return false;
    if (summary.schemaVersion === 2) return expected.checkSetId === summary.checkSetId;
    const [single] = plan.checks;
    return single?.directory === '.' && VerificationScope.digest(single.command) === summary.commandId;
  }
}
