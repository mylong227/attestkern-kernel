import type { ConformalDecisionEvidence } from '../../../../contracts/ports/security/conformalEvidence/conformalDecisionEvidence.ts';
import { AutonomyCalibrator } from "../../../security/autonomyCalibrator.ts";

/** 校准放行端口装配项。 */
export interface CalibratedApprovalOptions {
  /** 校准运行时（吸收单元 + 维护阈值；α 也从它取，避免双源）。 */
  readonly calibrator: AutonomyCalibrator;
  /** 放行证据回调（缺省只写结构化日志）。 */
  readonly onRelax?: ((evidence: ConformalDecisionEvidence) => void) | undefined;
}
