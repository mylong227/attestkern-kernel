import type { EvalGateEvidenceCall } from './evalGateEvidenceCall.ts';
import type { EvalGateEvidenceRules } from './evalGateEvidenceRules.ts';

/** 单个任务的轨迹证据。 */
export interface EvalGateEvidenceTrajectory {
  readonly taskId: string;
  readonly calls: readonly EvalGateEvidenceCall[];
  readonly rules: EvalGateEvidenceRules;
}
