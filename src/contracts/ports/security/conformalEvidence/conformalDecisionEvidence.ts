import type { CalibrationUnit } from "../calibrationUnit.ts";
import type { ToolEffectClass } from '../contextTaint/toolEffectClass.ts';
import type { RiskFeatures } from "../toolIntent.ts";

/** 一次共形放行的完整证据（决策字段 + 可重算阈值所需的单元）。 */
export interface ConformalDecisionEvidence {
  /** 会话 id（证据隔离键）。 */
  readonly sessionId: string;
  /** 工具调用 id（与 `decision.toolCallId` 同源）。 */
  readonly toolCallId: string;
  /** 工具名。 */
  readonly toolName: string;
  /** 效果类（分层的校准面）。 */
  readonly effectClass: ToolEffectClass;
  /** 本次调用的确定性风险分。 */
  readonly riskScore: number;
  /** 放行阈值（判据 `riskScore < threshold`）。 */
  readonly threshold: number;
  /** 该类风险预算 α。 */
  readonly alpha: number;
  /** M45 全类合并校准集摘要（日志连续性）。 */
  readonly calibrationDigest: string;
  /** 该效果类校准单元摘要（离线重算口径）。 */
  readonly classDigest: string;
  /** 该类校准单元数。 */
  readonly unitCount: number;
  /** 最少校准单元数（离线复核的下界）。 */
  readonly minCalibration: number;
  /** 放行瞬间三类校准单元（全类摘要与类摘要都由它可重算）。 */
  readonly unitsByClass: Readonly<Record<ToolEffectClass, readonly CalibrationUnit[]>>;
  /** 风险分实际使用的特征向量（离线重算 riskScore）。 */
  readonly riskFeatures: RiskFeatures;
  /** 风险权重模型摘要（权重文件变化时旧证据不可复核，fail-closed）。 */
  readonly riskModelDigest: string;
}
