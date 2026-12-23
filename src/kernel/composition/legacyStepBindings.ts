import { ToolResultPipeline } from '../security/toolResultPipeline.ts';
import { ToolGate } from './toolGate.ts';
import { StepContextBuilder } from '../context/stepContextBuilder.ts';
import { StepToolExecutor } from '../core/stepToolExecutor.ts';
import type { ModelInvocationDeps } from '../core/stepTypes/modelInvocationDeps.ts';
import type { StepRunnerDeps } from '../core/stepTypes/stepRunnerDeps.ts';

/** 只适配冻结的 /runtime 单参数构造器。旧宿主迁移且弃用期结束后随旧签名移除。 */
export class LegacyStepBindings {
  public static bind(input: StepRunnerDeps): [ModelInvocationDeps, StepContextBuilder, StepToolExecutor] {
    const { recorder, sessionId, sessionState, compactor, budgetMeter, contextWindowTokens, fragments } = input;
    const shared = { recorder, sessionId, sessionState, compactor, budgetMeter, contextWindowTokens, fragments };
    return [{
      ...shared,
      model: input.model,
      fallbackModel: input.fallbackModel,
      reasoningEffort: input.reasoningEffort,
      maxOutputTokens: input.maxOutputTokens,
      maxOutputRecoveries: input.maxOutputRecoveries,
      live: input.live,
      calibrator: input.calibrator,
      signal: input.signal,
      sandbox: input.sandbox,
    }, new StepContextBuilder({
      ...shared,
      tools: input.tools,
      flags: input.flags,
      discovery: input.discovery,
      workspaceRoot: input.workspaceRoot,
      attachmentRoot: input.attachmentRoot,
      budgetDegrade: input.budgetDegrade,
      projectInstructionsLoader: input.projectInstructionsLoader,
      projectInstructionsEnabled: input.projectInstructionsEnabled,
      retrievalContext: input.retrievalContext,
      repoMap: input.repoMap,
      contextPolicy: input.contextPolicy,
    }), LegacyStepBindings.tools(input)];
  }

  public static tools(input: StepRunnerDeps): StepToolExecutor {
    return new StepToolExecutor({
      tools: input.tools,
      toolCallTimeoutMs: input.toolCallTimeoutMs,
      toolResourceGate: input.toolResourceGate,
      flags: input.flags,
      native: input.native,
      failureAdvisor: input.failureAdvisor,
      calibration: input.calibration,
      delegationChain: input.delegationChain,
      access: {
        approvals: input.approvals,
        approvalSuspend: input.approvalSuspend,
        gate: input.gate ?? new ToolGate({
          approvals: input.approvals,
          sandbox: input.sandbox,
          escalation: input.escalation,
          elevatedSandbox: input.elevatedSandbox,
        }),
        capflowInheritedTask: input.capflowInheritedTask,
        recorder: input.recorder,
        signal: input.signal,
      },
    }, {
      sandbox: input.sandbox,
      escalation: input.escalation,
      elevatedSandbox: input.elevatedSandbox,
      capflow: input.capflow,
      effectJournal: input.effectJournal,
      authorizationLedger: input.authorizationLedger,
      accounting: {
        recorder: input.recorder,
        auditRecords: input.auditRecords,
        auditPrincipal: input.auditPrincipal,
        auditRecorderFactory: input.auditRecorderFactory,
        policySnapshotHash: input.policySnapshotHash,
        conformalEvidence: input.conformalEvidence,
        calibrationUnitsJournal: input.calibrationUnitsJournal,
        conformalSnapshotId: input.conformalSnapshotId,
      },
      cta: {
        mode: input.ctaMode ?? 'off',
        stepUp: input.ctaStepUp,
        signer: input.ctaSigner,
        taintEvaluator: input.taintEvaluator,
        attestationBuilder: input.ctaAttestationBuilder,
      },
    }, {
      pipeline: new ToolResultPipeline({
        supervisor: input.supervisor,
        budgetMeter: input.budgetMeter,
        spiller: input.spiller,
        attachmentSpiller: input.attachmentSpiller,
        promptInjectionGuard: input.promptInjectionGuard,
        promptInjectionGuardWeakPolicy: input.promptInjectionGuardWeakPolicy,
        promptInjectionGuardThresholds: input.promptInjectionGuardThresholds,
      }),
      recording: {
        hooks: input.hooks,
        supervisor: input.supervisor,
        repoMapContext: input.repoMapContext,
        workspaceRoot: input.workspaceRoot,
        turnDiff: input.turnDiff,
      },
    });
  }
}
