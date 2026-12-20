import type { StepRunnerDeps } from './stepRunnerDeps.ts';

/**
 * 工具执行批协作者（`StepToolExecutor` 及其三个下游）实际读取的依赖字段（阶段4步骤4-b）。
 *
 * `StepToolExecutor` 把同一份 deps 传给 `ToolCallAuditTrail` / `ToolResultRecorder` /
 * `StepToolCapflow`，因此本契约是四者字段的并集（39 字段），而非仅执行器自身那 30 个。
 * 这样每个字段的消费点仍可逐项核对，且下游协作者各有更窄的独立契约。
 */
export type ToolBatchDeps = Pick<
  StepRunnerDeps,
  | 'approvals'
  | 'approvalSuspend'
  | 'attachmentSpiller'
  | 'auditPrincipal'
  | 'auditRecorderFactory'
  | 'auditRecords'
  | 'authorizationLedger'
  | 'budgetMeter'
  | 'calibration'
  | 'calibrationUnitsJournal'
  | 'capflow'
  | 'capflowInheritedTask'
  | 'conformalEvidence'
  | 'conformalSnapshotId'
  | 'ctaAttestationBuilder'
  | 'ctaMode'
  | 'ctaSigner'
  | 'ctaStepUp'
  | 'delegationChain'
  | 'taintEvaluator'
  | 'effectJournal'
  | 'elevatedSandbox'
  | 'escalation'
  | 'failureAdvisor'
  | 'flags'
  | 'gate'
  | 'hooks'
  | 'native'
  | 'policySnapshotHash'
  | 'promptInjectionGuard'
  | 'promptInjectionGuardThresholds'
  | 'promptInjectionGuardWeakPolicy'
  | 'recorder'
  | 'repoMapContext'
  | 'sandbox'
  | 'signal'
  | 'spiller'
  | 'supervisor'
  | 'toolCallTimeoutMs'
  | 'toolResourceGate'
  | 'tools'
  | 'turnDiff'
  | 'workspaceRoot'
>;
