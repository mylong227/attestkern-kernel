import type { ConformalDecisionEvidence } from '../../../../contracts/ports/security/conformalEvidence/conformalDecisionEvidence.ts';
import type { AutonomyCalibrationPort } from '../../../../contracts/ports/security/autonomyCalibrationPort.ts';
import type { RiskScoringPort } from '../../../../contracts/ports/security/riskScoringPort.ts';
import type { TaintEvaluatorPort } from '../../../../contracts/ports/security/contextTaint/taintEvaluatorPort.ts';

/** 校准放行端口装配项（阶段4-d-6-b：三端口由组合根装配，core 不 import 安全实现）。 */
export interface CalibratedApprovalOptions {
  /** 校准运行时（吸收单元 + 维护阈值；α 也从它取，避免双源）。 */
  readonly calibrator: AutonomyCalibrationPort;
  /** 风险评分端口（共形分数与特征向量口径，与 AAT 离线复核逐位同一）。 */
  readonly riskScorer: RiskScoringPort;
  /** 污点评估端口（效果类判定口径，与 CTA 执行器同源）。 */
  readonly taint: TaintEvaluatorPort;
  /** 放行证据回调（缺省只写结构化日志）。 */
  readonly onRelax?: ((evidence: ConformalDecisionEvidence) => void) | undefined;
}
