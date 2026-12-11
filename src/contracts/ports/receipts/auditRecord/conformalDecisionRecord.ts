import type { ToolEffectClass } from '../../security/contextTaint/toolEffectClass.ts';
import type { RiskFeatures } from "../../security/toolIntent.ts";

/**
 * 共形放行证据（M47）：一次「审批升级被统计放行」的决策字段。
 *
 * 只描述**审批层**的放行依据；最终执行结果仍在 `AuditDecisionRecord.result` 里。
 * 沙箱/计划/污点等绝对面即使随后拒绝，本块仍如实保留「审批层当时放行了」。
 */
export interface ConformalDecisionRecord {
  /** 该类风险预算 α。 */
  readonly alpha: number;
  /** 放行阈值（判据 `riskScore < threshold`）。 */
  readonly threshold: number;
  /** 本次调用的确定性风险分。 */
  readonly riskScore: number;
  /** 效果类。 */
  readonly effectClass: ToolEffectClass;
  /** M45 全类合并校准集摘要（日志连续性）。 */
  readonly calibrationDigest: string;
  /** 该效果类校准单元摘要（离线重算口径）。 */
  readonly classDigest: string;
  /** 校准快照记录 id（同一链上前一条 `calibration_snapshot`）。 */
  readonly calibrationSnapshotId: string;
  /** 该类校准单元数。 */
  readonly unitCount: number;
  /** 风险分实际使用的特征向量（M47：离线重算 riskScore）。 */
  readonly riskFeatures: RiskFeatures;
  /** 风险权重模型摘要（权重文件变化时复核 fail-closed）。 */
  readonly riskModelDigest: string;
}
