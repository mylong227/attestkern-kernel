import type { StepRunnerDeps } from './stepRunnerDeps.ts';

/** 审计记账协作者（`ToolCallAuditTrail`）实际读取的依赖字段（阶段4步骤4-b）。 */
export type StepAccountingDeps = Pick<
  StepRunnerDeps,
  | 'auditPrincipal'
  | 'auditRecorderFactory'
  | 'auditRecords'
  | 'calibrationUnitsJournal'
  | 'conformalEvidence'
  | 'conformalSnapshotId'
  | 'policySnapshotHash'
  | 'recorder'
>;
